import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron } from '@nestjs/schedule';
import {
  Car,
  CarReminderMute,
  CarStatus,
  Document,
  Prisma,
  ReminderSnooze,
} from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { MailLang } from '../mail/templates/base-email.template';
import { normalizeDocKind } from '../mail/templates/document-expiring.template';
import { MailService } from '../mail/mail.service';
import { NotificationsService } from '../notifications/notifications.service';
import { FeatureAccessService } from '../../common/features/feature-access.service';
import {
  DEFAULT_REMINDER_DAYS,
  EMAIL_RETRY_DAYS,
  MS_PER_DAY,
  UserWithSettings,
  daysUntil,
  dueReminderOffset,
  reminderCarLabel,
  reminderLang,
  startOfDay,
  uniqueRecipients,
} from '../../common/reminders/reminder.util';
import { reminderTargetDoc } from '../../common/reminders/target-doc.util';
import {
  carMuteMapKey,
  isCarMuted,
  snoozeMapKey,
  snoozeState,
} from '../reminder-snooze/reminder-snooze.service';

type CarWithRecipients = Car & {
  user: UserWithSettings;
  access_entries: { user: UserWithSettings }[];
  documents: Document[];
};

/** A snooze-end reminder is still sent for a document that expired at most this many days ago. */
const SNOOZE_END_MAX_DAYS_EXPIRED = 30;

export interface RunOptions {
  /** Compute and log who would be notified; send and write nothing. */
  dryRun?: boolean;
  /** Pretend this is today (for verifying offsets). */
  today?: Date;
  /** Restrict recipients to this user (testing real sends safely). */
  onlyUserId?: number;
}

export interface ReminderCandidate {
  userId: number;
  email: string;
  carId: number;
  carLabel: string;
  docType: string;
  expiresAt: Date;
  daysLeft: number;
  action: 'send' | 'already-sent' | 'retry-email' | 'snooze-end';
}

export interface RunSummary {
  dryRun: boolean;
  today: string;
  carsScanned: number;
  docsConsidered: number;
  inApp: number;
  push: number;
  emailSent: number;
  emailFailed: number;
  failures: number;
  candidates: ReminderCandidate[];
}

@Injectable()
export class DocumentRemindersService {
  private readonly logger = new Logger(DocumentRemindersService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly notificationsService: NotificationsService,
    private readonly mailService: MailService,
    private readonly configService: ConfigService,
    private readonly featureAccess: FeatureAccessService,
  ) {}

  @Cron('0 8 * * *')
  async checkExpiringDocuments(): Promise<void> {
    if (this.configService.get<string>('REMINDERS_CRON_DISABLED') === 'true') {
      this.logger.log('reminder cron disabled by env');
      return;
    }
    try {
      await this.run();
    } catch (error) {
      this.logger.error(
        `Document reminder run crashed: ${(error as Error).message}`,
        (error as Error).stack,
      );
    }
  }

  async run(options: RunOptions = {}): Promise<RunSummary> {
    const dryRun = options.dryRun ?? false;
    const now = options.today ?? new Date();
    const today = startOfDay(now);
    const summary: RunSummary = {
      dryRun,
      today: today.toLocaleDateString('sv-SE'),
      carsScanned: 0,
      docsConsidered: 0,
      inApp: 0,
      push: 0,
      emailSent: 0,
      emailFailed: 0,
      failures: 0,
      candidates: [],
    };
    this.logger.log(
      `Document reminder run started (today=${summary.today}, dryRun=${dryRun})`,
    );

    // Loaded once for the whole run, not per car — orgs with 'documents' off don't get reminded.
    const disabledOrgIds = await this.featureAccess.disabledOrgIds('documents');

    const allCars = (await this.prisma.car.findMany({
      where: {
        status: CarStatus.ACTIVE,
        documents: { some: { is_active: true, expiry_date: { not: null } } },
      },
      include: {
        user: { include: { settings: true } },
        access_entries: {
          where: { accepted_at: { not: null } },
          include: { user: { include: { settings: true } } },
        },
        documents: { where: { is_active: true, expiry_date: { not: null } } },
      },
    })) as CarWithRecipients[];

    // Personal cars (organization_id null) are never skipped.
    const cars = allCars.filter(
      (car) =>
        car.organization_id == null || !disabledOrgIds.has(car.organization_id),
    );
    summary.carsScanned = cars.length;

    // One query for every recipient's private car label (see CarUserNickname).
    const nicknameRows = await this.prisma.carUserNickname.findMany({
      where: { car_id: { in: cars.map((c) => c.id) } },
    });
    const nicknames = new Map(
      nicknameRows.map((r) => [`${r.car_id}:${r.user_id}`, r.nickname]),
    );

    // Per-user snoozes of documents (ReminderSnooze, keyed by document id).
    const snoozeRows = await this.prisma.reminderSnooze.findMany({
      where: { kind: 'DOCUMENT', car_id: { in: cars.map((c) => c.id) } },
    });
    const snoozes = new Map<string, ReminderSnooze>(
      snoozeRows.map((r) => [snoozeMapKey(r.user_id, r.kind, r.item_key), r]),
    );

    // Per-user car mutes: nothing is sent (or retried) for a muted car; an ended timed mute just stops filtering.
    const muteRows = await this.prisma.carReminderMute.findMany({
      where: { car_id: { in: cars.map((c) => c.id) } },
    });
    const mutes = new Map(
      muteRows.map((r) => [carMuteMapKey(r.user_id, r.car_id), r]),
    );

    // What was already sent, per user+car+type+expiry: a missed reminder is made up only when nothing covers it.
    const sentRows = await this.prisma.documentReminderSent.findMany({
      where: { car_id: { in: cars.map((c) => c.id) } },
    });
    const sentKey = (
      userId: number,
      carId: number,
      docType: string,
      expiry: Date,
    ) => `${userId}:${carId}:${docType}:${expiry.getTime()}`;
    const sentOffsets = new Map<string, number[]>();
    for (const r of sentRows) {
      const k = sentKey(r.user_id, r.car_id, r.doc_type, r.expiry_date);
      sentOffsets.set(k, [...(sentOffsets.get(k) ?? []), r.days_before]);
    }

    for (const car of cars) {
      const recipients = uniqueRecipients(car).filter(
        (u) =>
          (options.onlyUserId == null || u.id === options.onlyUserId) &&
          !isCarMuted(mutes.get(carMuteMapKey(u.id, car.id)), now),
      );
      for (const doc of this.currentDocuments(car.documents)) {
        summary.docsConsidered++;
        const expiresAt = doc.expiry_date as Date;
        const daysLeft = daysUntil(expiresAt, today);
        if (daysLeft < -SNOOZE_END_MAX_DAYS_EXPIRED) continue;
        const docType = this.dedupType(doc);

        for (const user of recipients) {
          const remindersEnabled =
            user.settings?.expiry_reminders_enabled ?? true;
          const reminderDays =
            user.settings?.expiry_reminder_days ?? DEFAULT_REMINDER_DAYS;
          if (!remindersEnabled) continue;
          const snooze = snoozes.get(
            snoozeMapKey(user.id, 'DOCUMENT', String(doc.id)),
          );
          const snoozed = snoozeState(snooze, today);
          if (snoozed === 'silent') continue;
          if (snoozed === 'ended') {
            // A timed snooze elapsed: ONE reminder now whatever the offsets say, then back to the normal cadence.
            try {
              await this.handleSnoozeEnd(
                summary,
                user,
                car,
                reminderCarLabel(car, nicknames.get(`${car.id}:${user.id}`)),
                doc,
                docType,
                daysLeft,
                snooze as ReminderSnooze,
              );
            } catch (error) {
              summary.failures++;
              this.logger.error(
                `Snooze-end reminder failed (user ${user.id}, car ${car.id}, ${docType}): ${(error as Error).message}`,
                (error as Error).stack,
              );
            }
            continue;
          }
          const offset = dueReminderOffset({
            daysLeft,
            reminderDays,
            sentOffsets:
              sentOffsets.get(sentKey(user.id, car.id, docType, expiresAt)) ??
              [],
            expiresAt,
            pausedUntil: [
              snooze?.until,
              mutes.get(carMuteMapKey(user.id, car.id))?.until,
            ],
          });
          if (offset == null) continue;

          try {
            await this.handleReminder(
              summary,
              user,
              car,
              reminderCarLabel(car, nicknames.get(`${car.id}:${user.id}`)),
              docType,
              expiresAt,
              daysLeft,
              offset,
              doc.id,
            );
          } catch (error) {
            summary.failures++;
            this.logger.error(
              `Reminder failed (user ${user.id}, car ${car.id}, ${docType}, ${daysLeft}d): ${(error as Error).message}`,
              (error as Error).stack,
            );
          }
        }
      }
    }

    await this.retryFailedEmails(
      summary,
      nicknames,
      options.onlyUserId,
      mutes,
      now,
    );

    this.logger.log(
      `Document reminder run finished (dryRun=${dryRun}): cars=${summary.carsScanned} docs=${summary.docsConsidered} ` +
        `candidates=${summary.candidates.filter((c) => c.action !== 'already-sent').length} ` +
        `inApp=${summary.inApp} push=${summary.push} emailSent=${summary.emailSent} ` +
        `emailFailed=${summary.emailFailed} failures=${summary.failures}`,
    );
    return summary;
  }

  /**
   * Fresh send: in-app notification (which also delivers over WebSocket, or push when the
   * user has no live socket) first, then the dedup row, then email. The row is written only
   * once the notification went out and carries `email_sent` — so a failed email is retried
   * (email only) by retryFailedEmails without re-sending the notification/push.
   */
  private async handleReminder(
    summary: RunSummary,
    user: UserWithSettings,
    car: CarWithRecipients,
    carLabel: string,
    docType: string,
    expiresAt: Date,
    daysLeft: number,
    /** The chosen offset this counts as; above `daysLeft` when a missed one is made up. */
    offset: number,
    docId: number,
  ): Promise<void> {
    const existing = await this.prisma.documentReminderSent.findUnique({
      where: {
        user_id_car_id_doc_type_expiry_date_days_before: {
          user_id: user.id,
          car_id: car.id,
          doc_type: docType,
          expiry_date: expiresAt,
          days_before: offset,
        },
      },
    });
    const candidate: ReminderCandidate = {
      userId: user.id,
      email: user.email,
      carId: car.id,
      carLabel,
      docType,
      expiresAt,
      daysLeft,
      action: existing ? 'already-sent' : 'send',
    };
    summary.candidates.push(candidate);
    // A pending email for an existing row is handled by retryFailedEmails.
    if (existing) return;

    if (summary.dryRun) {
      this.logger.log(
        `[dry-run] would notify user ${user.id} <${user.email}>: ${docType} of car ${car.id} "${carLabel}" ` +
          `expires ${expiresAt.toISOString().slice(0, 10)} (daysLeft=${daysLeft}, lang=${reminderLang(user)})`,
      );
      return;
    }

    const lang = reminderLang(user);
    await this.notificationsService.create(
      user.id,
      'DOCUMENT_EXPIRING',
      {
        carId: car.id,
        carLabel,
        docType: normalizeDocKind(docType.split(':')[0]),
        docTypeRaw: docType,
        docId,
        expiresAt,
        daysLeft,
        lang,
      },
      { forcePush: true },
    ); // phone push even if a desktop tab holds a WebSocket; push errors are swallowed inside create
    summary.inApp++;
    summary.push++;

    let row;
    try {
      row = await this.prisma.documentReminderSent.create({
        data: {
          user_id: user.id,
          car_id: car.id,
          doc_type: docType,
          expiry_date: expiresAt,
          days_before: offset,
          email_sent: false,
        },
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      )
        return;
      throw error;
    }
    await this.sendEmail(
      summary,
      row.id,
      user,
      carLabel,
      docType,
      expiresAt,
      daysLeft,
    );
  }

  private async sendEmail(
    summary: RunSummary,
    rowId: number,
    user: UserWithSettings,
    carLabel: string,
    docType: string,
    expiresAt: Date,
    daysLeft: number,
  ): Promise<void> {
    const ok = await this.mailService.sendDocumentExpiring(
      user.email,
      reminderLang(user),
      {
        carLabel,
        docType: docType.split(':')[0],
        expiresAt,
        daysLeft,
        appUrl: this.configService.get<string>(
          'FE_BASE_URL',
          'http://localhost:4200',
        ),
      },
    );
    if (ok) {
      summary.emailSent++;
      await this.prisma.documentReminderSent.update({
        where: { id: rowId },
        data: { email_sent: true },
      });
    } else {
      summary.emailFailed++;
    }
  }

  /**
   * The single reminder after a timed snooze ended (the doc is still the current one). Dedup lives on the
   * snooze row (`end_notified_at`); the email is attempted once and not retried.
   */
  private async handleSnoozeEnd(
    summary: RunSummary,
    user: UserWithSettings,
    car: CarWithRecipients,
    carLabel: string,
    doc: Document,
    docType: string,
    daysLeft: number,
    snooze: ReminderSnooze,
  ): Promise<void> {
    const expiresAt = doc.expiry_date as Date;
    summary.candidates.push({
      userId: user.id,
      email: user.email,
      carId: car.id,
      carLabel,
      docType,
      expiresAt,
      daysLeft,
      action: 'snooze-end',
    });
    if (summary.dryRun) {
      this.logger.log(
        `[dry-run] would send snooze-end reminder to user ${user.id} <${user.email}>: ${docType} of car ${car.id} (daysLeft=${daysLeft})`,
      );
      return;
    }
    const lang = reminderLang(user);
    await this.notificationsService.create(
      user.id,
      'DOCUMENT_EXPIRING',
      {
        carId: car.id,
        carLabel,
        docType: normalizeDocKind(docType.split(':')[0]),
        docTypeRaw: docType,
        docId: doc.id,
        expiresAt,
        daysLeft,
        snoozeEnd: true,
        lang,
      },
      { forcePush: true },
    );
    summary.inApp++;
    summary.push++;
    await this.prisma.reminderSnooze.update({
      where: { id: snooze.id },
      data: { end_notified_at: new Date() },
    });
    const ok = await this.mailService.sendDocumentExpiring(user.email, lang, {
      carLabel,
      docType: docType.split(':')[0],
      expiresAt,
      daysLeft,
      appUrl: this.configService.get<string>(
        'FE_BASE_URL',
        'http://localhost:4200',
      ),
    });
    if (ok) summary.emailSent++;
    else summary.emailFailed++;
  }

  /** Re-sends only the email for reminders whose email failed earlier (notification/push already went out). */
  private async retryFailedEmails(
    summary: RunSummary,
    nicknames: Map<string, string>,
    onlyUserId?: number,
    mutes?: Map<string, CarReminderMute>,
    now = new Date(),
  ): Promise<void> {
    const rows = await this.prisma.documentReminderSent.findMany({
      where: {
        ...(onlyUserId != null ? { user_id: onlyUserId } : {}),
        email_sent: false,
        sent_at: { gte: new Date(Date.now() - EMAIL_RETRY_DAYS * MS_PER_DAY) },
      },
      include: { user: { include: { settings: true } }, car: true },
    });
    // Latest expiry per car+type among active docs: a row for an older expiry is superseded, no retry.
    const activeDocs = await this.prisma.document.findMany({
      where: {
        car_id: { in: [...new Set(rows.map((r) => r.car_id))] },
        is_active: true,
        expiry_date: { not: null },
      },
    });
    const latestExpiry = new Map<string, number>();
    for (const doc of activeDocs) {
      const key = `${doc.car_id}:${this.dedupType(doc)}`;
      const t = startOfDay(doc.expiry_date as Date).getTime();
      if (t > (latestExpiry.get(key) ?? -Infinity)) latestExpiry.set(key, t);
    }
    for (const row of rows) {
      if (isCarMuted(mutes?.get(carMuteMapKey(row.user_id, row.car_id)), now))
        continue;
      if (
        (latestExpiry.get(`${row.car_id}:${row.doc_type}`) ?? -Infinity) >
        startOfDay(row.expiry_date).getTime()
      )
        continue;
      // Counted again: the offset is not the number of days left on a later retry or for a made-up reminder.
      const daysLeft = daysUntil(row.expiry_date, startOfDay(now));
      const carLabel = reminderCarLabel(
        row.car,
        nicknames.get(`${row.car_id}:${row.user_id}`),
      );
      summary.candidates.push({
        userId: row.user_id,
        email: row.user.email,
        carId: row.car_id,
        carLabel,
        docType: row.doc_type,
        expiresAt: row.expiry_date,
        daysLeft,
        action: 'retry-email',
      });
      if (summary.dryRun) {
        this.logger.log(
          `[dry-run] would retry email for reminder row ${row.id} (user ${row.user_id}, car ${row.car_id})`,
        );
        continue;
      }
      try {
        await this.sendEmail(
          summary,
          row.id,
          row.user,
          carLabel,
          row.doc_type,
          row.expiry_date,
          daysLeft,
        );
      } catch (error) {
        summary.failures++;
        this.logger.error(
          `Email retry failed for reminder row ${row.id}: ${(error as Error).message}`,
        );
      }
    }
  }

  /**
   * One document per type to remind about: the latest-expiring active one. Any later-expiring doc of
   * the same (car, type) supersedes the older ones, gap or not, so nothing is sent for them (see
   * `reminderTargetDoc`). Vignettes are kept per country — a foreign vignette must not hide the home (RO) one.
   */
  private currentDocuments(docs: Document[]): Document[] {
    const byType = new Map<string, Document[]>();
    for (const doc of docs) {
      if (!doc.expiry_date) continue;
      const key = this.dedupType(doc);
      byType.set(key, [...(byType.get(key) ?? []), doc]);
    }
    return [...byType.values()].map(
      (group) => reminderTargetDoc(group) as Document,
    );
  }

  /** 'RCA', 'ITP', 'ROV' (home vignette), 'ROV:DE' (foreign vignette), 'CASCO', ... */
  private dedupType(doc: Document): string {
    const type = doc.document_type === 'ROVINIETA' ? 'ROV' : doc.document_type;
    return type === 'ROV' && doc.country && doc.country !== 'RO'
      ? `ROV:${doc.country}`
      : type;
  }
}
