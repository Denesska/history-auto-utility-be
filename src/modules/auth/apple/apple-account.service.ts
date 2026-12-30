import {
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
} from '@nestjs/common';
import { randomUUID } from 'crypto';
import { Prisma, User } from '@prisma/client';
import { PrismaService } from '../../../prisma/prisma.service';
import { AppleIdentity } from './apple-token.verifier';

/** `google_id` is the session subject of every account; Apple-only ones get this prefix (company ones use `local:`). */
export const APPLE_ACCOUNT_PREFIX = 'apple:';

const RELAY_EMAIL = /@(privaterelay\.appleid\.com|private\.icloud\.com)$/i;
const NAME_MAX = 100;

export interface AppleName {
  firstName?: unknown;
  lastName?: unknown;
}

/**
 * Which HAU account an Apple identity signs in to:
 * 1. the account already carrying this Apple `sub` (email and name are not touched);
 * 2. otherwise, only with an email Apple has verified: the single existing personal account with that
 *    email gets the `sub`. Company-managed, disabled and already Apple-linked accounts never do;
 * 3. otherwise a new account.
 */
@Injectable()
export class AppleAccountService {
  private readonly logger = new Logger(AppleAccountService.name);

  constructor(private readonly prisma: PrismaService) {}

  async resolve(identity: AppleIdentity, name: AppleName = {}): Promise<User> {
    const known = await this.prisma.user.findUnique({
      where: { apple_sub: identity.sub },
    });
    if (known) return this.assertEnabled(known);

    if (!identity.email) {
      throw new ForbiddenException({
        code: 'APPLE_EMAIL_REQUIRED',
        message: 'Apple did not share an email address',
      });
    }
    if (!identity.emailVerified) {
      throw new ForbiddenException({
        code: 'APPLE_EMAIL_UNVERIFIED',
        message: 'The Apple email address is not verified',
      });
    }

    const matches = await this.prisma.user.findMany({
      where: { email: { equals: identity.email, mode: 'insensitive' } },
      take: 2,
    });
    if (matches.length > 1) throw accountConflict();
    if (matches.length === 1)
      return this.link(matches[0], identity.sub, identity.email);

    const relay = RELAY_EMAIL.test(identity.email);
    const firstName =
      cleanName(name.firstName) || (relay ? '' : identity.email.split('@')[0]);
    const user = await this.prisma.user.create({
      data: {
        google_id: `${APPLE_ACCOUNT_PREFIX}${randomUUID()}`,
        apple_sub: identity.sub,
        email: identity.email,
        first_name: firstName,
        last_name: cleanName(name.lastName),
        picture: '',
      },
    });
    this.logger.log(`Created account ${user.id} through Sign in with Apple`);
    return user;
  }

  private async link(user: User, sub: string, email: string): Promise<User> {
    this.assertEnabled(user);
    if (user.is_company_managed) {
      throw new ForbiddenException({
        code: 'COMPANY_ACCOUNT_PERSONAL_LOGIN',
        message: 'Company accounts sign in with their username and password',
      });
    }
    if (user.apple_sub) throw accountConflict();
    let linked: User;
    try {
      // The eligibility checks must hold at the write, not just at the earlier read.
      // A concurrent link or eligibility change must never overwrite an Apple identity.
      linked = await this.prisma.user.update({
        where: {
          id: user.id,
          apple_sub: null,
          disabled_at: null,
          is_company_managed: false,
          AND: { email: { equals: email, mode: 'insensitive' } },
        },
        data: { apple_sub: sub },
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        (error.code === 'P2025' || error.code === 'P2002')
      ) {
        throw accountConflict();
      }
      throw error;
    }
    this.logger.log(
      `Linked Sign in with Apple to account ${user.id} by verified email`,
    );
    return linked;
  }

  private assertEnabled(user: User): User {
    if (user.disabled_at) {
      throw new ForbiddenException({
        code: 'ACCOUNT_DISABLED',
        message: 'This account is disabled',
      });
    }
    return user;
  }
}

function accountConflict(): ConflictException {
  return new ConflictException({
    code: 'APPLE_ACCOUNT_CONFLICT',
    message:
      'This email belongs to an account that cannot be linked to this Apple ID',
  });
}

/** The name comes from the client, outside the signed token: display text only. */
function cleanName(value: unknown): string {
  return typeof value === 'string' ? value.trim().slice(0, NAME_MAX) : '';
}
