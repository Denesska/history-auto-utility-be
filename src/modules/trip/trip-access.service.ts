import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NotificationType, Prisma, Trip, User } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { CarAccessService } from '../car-access/car-access.service';
import { MailService } from '../mail/mail.service';
import {
  MailLang,
  resolveMailLang,
} from '../mail/templates/base-email.template';
import { NotificationsService } from '../notifications/notifications.service';
import { InviteTripUserDto, TripAccessDto } from './dto/trip-access.dto';

const USER_SELECT = {
  id: true,
  email: true,
  first_name: true,
  last_name: true,
  picture: true,
} as const;
type TripRef = Pick<Trip, 'id' | 'car_id'>;

const fullName = (u: { first_name: string; last_name: string }): string =>
  `${u.first_name} ${u.last_name}`.trim();

/**
 * Who may open a trip: anyone with access to its car (as before) or a user the trip was shared with
 * (accepted TripUserAccess row, no roles - full read/write on the trip, nothing on the car).
 * Also owns the share flow (invite / accept / decline / leave / remove).
 */
@Injectable()
export class TripAccessService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly carAccess: CarAccessService,
    private readonly mailService: MailService,
    private readonly configService: ConfigService,
    private readonly notifications: NotificationsService,
  ) {}

  // ── checks (used by TripService) ───────────────────────────────────────

  async hasCarAccess(carId: number, userId: number): Promise<boolean> {
    try {
      await this.carAccess.assertHasAccess(carId, userId);
      return true;
    } catch {
      return false;
    }
  }

  async hasSharedAccess(tripId: number, userId: number): Promise<boolean> {
    const row = await this.prisma.tripUserAccess.findUnique({
      where: { trip_id_user_id: { trip_id: tripId, user_id: userId } },
      select: { accepted_at: true },
    });
    return !!row?.accepted_at;
  }

  async hasTripAccess(trip: TripRef, userId: number): Promise<boolean> {
    return (
      (await this.hasCarAccess(trip.car_id, userId)) ||
      (await this.hasSharedAccess(trip.id, userId))
    );
  }

  async assertTripAccess(trip: TripRef, userId: number): Promise<void> {
    if (!(await this.hasTripAccess(trip, userId)))
      throw new ForbiddenException('No access to this trip');
  }

  /** `hasTripAccess` as a query filter, for reads that start from another table (the Journal). */
  async accessibleTripWhere(userId: number): Promise<Prisma.TripWhereInput> {
    return {
      OR: [
        { car_id: { in: await this.carAccess.getAccessibleCarIds(userId) } },
        {
          shared_users: {
            some: { user_id: userId, accepted_at: { not: null } },
          },
        },
      ],
    };
  }

  /** The trip creator or the owner of its car - the only ones who manage who the trip is shared with. */
  async isTripAdmin(
    trip: Pick<Trip, 'id' | 'car_id' | 'user_id'>,
    userId: number,
  ): Promise<boolean> {
    if (trip.user_id !== userId) {
      const car = await this.prisma.car.findUnique({
        where: { id: trip.car_id },
        select: { user_id: true },
      });
      if (car?.user_id !== userId) return false;
    }
    return this.hasTripAccess(trip, userId);
  }

  /**
   * Who may delete the trip for everybody: its creator, or the car owner once the creator has no access
   * to the car any more (otherwise nobody could). Both need car access, because deleting also cleans up
   * the car's Istoric and Documents. Returns a checker that looks each car and creator up once.
   */
  deletableCheck(
    userId: number,
  ): (trip: Pick<Trip, 'car_id' | 'user_id'>) => Promise<boolean> {
    const cache = new Map<string, Promise<boolean>>();
    const once = (key: string, load: () => Promise<boolean>) => {
      if (!cache.has(key)) cache.set(key, load());
      return cache.get(key)!;
    };
    const access = (carId: number, who: number) =>
      once(`access:${carId}:${who}`, () => this.hasCarAccess(carId, who));
    const owns = (carId: number) =>
      once(
        `owner:${carId}`,
        async () =>
          (
            await this.prisma.car.findUnique({
              where: { id: carId },
              select: { user_id: true },
            })
          )?.user_id === userId,
      );
    return async (trip) => {
      if (!(await access(trip.car_id, userId))) return false;
      if (trip.user_id === userId) return true;
      return (
        (await owns(trip.car_id)) && !(await access(trip.car_id, trip.user_id))
      );
    };
  }

  // ── remove for me ──────────────────────────────────────────────────────

  /**
   * Takes the trip out of the caller's lists only: a share is left for good, a trip reached through the
   * car is hidden (undoable with `unhide`). A user with both gets both.
   */
  async hide(
    tripId: number,
    userId: number,
  ): Promise<{ hidden: boolean; left_share: boolean }> {
    const trip = await this.findTripForUser(tripId, userId);
    if (await this.deletableCheck(userId)(trip)) {
      throw new BadRequestException({
        code: 'TRIP_HIDE_OWN',
        message: 'Delete the trip instead',
      });
    }
    const hidden = await this.hasCarAccess(trip.car_id, userId);
    if (hidden) {
      await this.prisma.tripHidden.upsert({
        where: { trip_id_user_id: { trip_id: tripId, user_id: userId } },
        create: { trip_id: tripId, user_id: userId },
        update: {},
      });
    }
    const { count } = await this.prisma.tripUserAccess.deleteMany({
      where: { trip_id: tripId, user_id: userId },
    });
    return { hidden, left_share: count > 0 };
  }

  async unhide(tripId: number, userId: number): Promise<void> {
    await this.prisma.tripHidden.deleteMany({
      where: { trip_id: tripId, user_id: userId },
    });
  }

  // ── list ───────────────────────────────────────────────────────────────

  async getAccessList(
    tripId: number,
    userId: number,
  ): Promise<TripAccessDto[]> {
    const trip = await this.findTripForUser(tripId, userId);
    const creator = await this.prisma.user.findUniqueOrThrow({
      where: { id: trip.user_id },
      select: USER_SELECT,
    });
    const rows = await this.prisma.tripUserAccess.findMany({
      where: { trip_id: tripId },
      orderBy: { created_at: 'asc' },
      include: {
        user: { select: USER_SELECT },
        invited_by: { select: USER_SELECT },
      },
    });
    const owner: TripAccessDto = {
      id: 0,
      trip_id: tripId,
      is_owner: true,
      user: creator,
      invited_by: null,
      pending: false,
      accepted_at: trip.created_at,
      created_at: trip.created_at,
    };
    return [owner, ...rows.map((r) => this.toDto(r))];
  }

  // ── invite ─────────────────────────────────────────────────────────────

  async invite(
    tripId: number,
    userId: number,
    dto: InviteTripUserDto,
  ): Promise<TripAccessDto> {
    const trip = await this.findTripForUser(tripId, userId);
    if (!(await this.isTripAdmin(trip, userId)))
      throw new ForbiddenException(
        'Only the trip creator or the car owner can share the trip',
      );
    const inviter = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
    });

    const email = dto.email.trim().toLowerCase();
    const target = await this.prisma.user.findUnique({
      where: { email },
      include: { settings: true },
    });
    if (!target)
      throw new NotFoundException(`No registered user with email ${email}`);
    if (target.id === inviter.id)
      throw new BadRequestException({
        code: 'TRIP_SHARE_SELF',
        message: 'Cannot invite yourself',
      });

    const existing = await this.prisma.tripUserAccess.findUnique({
      where: { trip_id_user_id: { trip_id: tripId, user_id: target.id } },
    });
    if (existing)
      throw new BadRequestException({
        code: 'TRIP_SHARE_ALREADY_INVITED',
        message: 'User already has access or a pending invitation',
      });
    if (
      target.id === trip.user_id ||
      (await this.hasCarAccess(trip.car_id, target.id))
    ) {
      throw new BadRequestException({
        code: 'TRIP_SHARE_ALREADY_HAS_ACCESS',
        message: 'User already has access to this trip through the car',
      });
    }

    // A share brings the trip back for someone who once removed it.
    await this.unhide(tripId, target.id);
    const entry = await this.prisma.tripUserAccess.create({
      data: {
        trip_id: tripId,
        user_id: target.id,
        invited_by_user_id: inviter.id,
      },
      include: {
        user: { select: USER_SELECT },
        invited_by: { select: USER_SELECT },
      },
    });

    const inviterName = fullName(inviter);
    // Notification first so the realtime push isn't delayed by the SMTP round-trip.
    await this.notifications.create(target.id, NotificationType.TRIP_SHARED, {
      tripId: trip.id,
      tripTitle: trip.name,
      carId: trip.car_id,
      invitedByName: inviterName,
    });
    const lang: MailLang = resolveMailLang(target.settings?.language);
    const base = this.configService
      .get<string>('FE_BASE_URL', 'http://localhost:4200')
      .replace(/\/+$/, '');
    await this.mailService.sendTripShareInvitation(target.email, lang, {
      inviterName,
      tripName: trip.name,
      appUrl: `${base}/main/trips/${trip.id}`,
    });

    return this.toDto(entry);
  }

  // ── accept / decline / leave ───────────────────────────────────────────

  async accept(tripId: number, userId: number): Promise<TripAccessDto> {
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
    });
    const key = { trip_id_user_id: { trip_id: tripId, user_id: userId } };
    const entry = await this.prisma.tripUserAccess.findUnique({ where: key });
    if (!entry)
      throw new NotFoundException('No invitation found for this trip');
    if (entry.accepted_at)
      throw new BadRequestException('Invitation already accepted');

    const updated = await this.prisma.tripUserAccess.update({
      where: key,
      data: { accepted_at: new Date() },
      include: {
        user: { select: USER_SELECT },
        invited_by: { select: USER_SELECT },
      },
    });

    const trip = await this.prisma.trip.findUnique({ where: { id: tripId } });
    if (trip) {
      await this.notifications.create(
        trip.user_id,
        NotificationType.TRIP_SHARE_ACCEPTED,
        {
          tripId: trip.id,
          tripTitle: trip.name,
          acceptedByName: fullName(user),
        },
      );
    }
    return this.toDto(updated);
  }

  /** Declines a pending invitation (deletes the row, notifies nobody). */
  async decline(tripId: number, userId: number): Promise<void> {
    const key = { trip_id_user_id: { trip_id: tripId, user_id: userId } };
    const entry = await this.prisma.tripUserAccess.findUnique({ where: key });
    if (!entry)
      throw new NotFoundException('No invitation found for this trip');
    if (entry.accepted_at)
      throw new BadRequestException(
        'Invitation already accepted; leave the trip instead',
      );
    await this.prisma.tripUserAccess.delete({ where: key });
  }

  /** A shared user removes themselves (accepted; a pending row can be dropped the same way). */
  async leave(tripId: number, userId: number): Promise<void> {
    const key = { trip_id_user_id: { trip_id: tripId, user_id: userId } };
    const entry = await this.prisma.tripUserAccess.findUnique({ where: key });
    if (!entry) throw new NotFoundException('Access record not found');
    await this.prisma.tripUserAccess.delete({ where: key });
  }

  // ── remove (by creator / car owner) ────────────────────────────────────

  async remove(
    tripId: number,
    userId: number,
    targetUserId: number,
  ): Promise<void> {
    const trip = await this.findTripForUser(tripId, userId);
    if (!(await this.isTripAdmin(trip, userId)))
      throw new ForbiddenException(
        'Only the trip creator or the car owner can manage sharing',
      );
    const remover = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
    });

    const key = { trip_id_user_id: { trip_id: tripId, user_id: targetUserId } };
    const entry = await this.prisma.tripUserAccess.findUnique({ where: key });
    if (!entry) throw new NotFoundException('Access record not found');
    await this.prisma.tripUserAccess.delete({ where: key });

    // A pending invitee never had access, so there is nothing to tell them.
    if (entry.accepted_at) {
      await this.notifications.create(
        targetUserId,
        NotificationType.TRIP_SHARE_REMOVED,
        {
          tripId: trip.id,
          tripTitle: trip.name,
          removedByName: fullName(remover),
        },
      );
    }
  }

  // ── helpers ────────────────────────────────────────────────────────────

  /** 404 for "missing" and "no access" alike so ids can't be probed. */
  private async findTripForUser(tripId: number, userId: number): Promise<Trip> {
    const trip = await this.prisma.trip.findUnique({ where: { id: tripId } });
    if (!trip || !(await this.hasTripAccess(trip, userId)))
      throw new NotFoundException('Trip not found');
    return trip;
  }

  private toDto(e: {
    id: number;
    trip_id: number;
    accepted_at: Date | null;
    created_at: Date;
    user: Pick<User, 'id' | 'email' | 'first_name' | 'last_name' | 'picture'>;
    invited_by: Pick<
      User,
      'id' | 'email' | 'first_name' | 'last_name' | 'picture'
    > | null;
  }): TripAccessDto {
    return {
      id: e.id,
      trip_id: e.trip_id,
      is_owner: false,
      user: e.user,
      invited_by: e.invited_by,
      pending: !e.accepted_at,
      accepted_at: e.accepted_at,
      created_at: e.created_at,
    };
  }
}
