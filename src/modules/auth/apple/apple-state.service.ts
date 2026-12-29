import { Injectable, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import { createHmac, randomBytes, timingSafeEqual } from 'crypto';

const FLOW_TTL_SECONDS = 10 * 60;

export interface AppleWebFlow {
  state: string;
  nonce: string;
  origin?: string;
  context: 'personal' | 'business';
}

/**
 * Server-issued nonce / state of a sign-in attempt. Kept in a signed value held by the client (a cookie
 * in the redirect flow, a challenge string in the native flow), so a restart loses nothing; a nonce is
 * accepted once.
 */
@Injectable()
export class AppleStateService {
  private readonly consumed = new Map<string, number>();

  constructor(
    private readonly jwtService: JwtService,
    private readonly config: ConfigService,
  ) {}

  createWebFlow(
    context: 'personal' | 'business',
    origin?: string,
  ): { flow: AppleWebFlow; cookie: string } {
    const flow: AppleWebFlow = {
      state: random(),
      nonce: random(),
      origin,
      context,
    };
    return { flow, cookie: this.sign('web', { ...flow }) };
  }

  /** The flow stored in the cookie, provided the `state` Apple posted back matches it. */
  readWebFlow(cookie: string | undefined, state: unknown): AppleWebFlow {
    const flow = this.read<AppleWebFlow>('web', cookie);
    const expected = Buffer.from(flow.state);
    const received = Buffer.from(typeof state === 'string' ? state : '');
    if (
      expected.length !== received.length ||
      !timingSafeEqual(expected, received)
    ) {
      throw invalidState();
    }
    return flow;
  }

  createNativeChallenge(): { nonce: string; challenge: string } {
    const nonce = random();
    return { nonce, challenge: this.sign('native', { nonce }) };
  }

  readNativeChallenge(challenge: string): string {
    return this.read<{ nonce: string }>('native', challenge).nonce;
  }

  /** Marks a nonce as used; a second use of the same one is a replay. */
  consume(nonce: string): void {
    const now = Date.now();
    for (const [value, expiresAt] of this.consumed) {
      if (expiresAt < now) this.consumed.delete(value);
    }
    if (this.consumed.has(nonce)) throw invalidState();
    this.consumed.set(nonce, now + FLOW_TTL_SECONDS * 1000);
  }

  private sign(kind: 'web' | 'native', payload: object): string {
    return this.jwtService.sign(payload, {
      secret: this.secret(kind),
      algorithm: 'HS256',
      expiresIn: FLOW_TTL_SECONDS,
    });
  }

  private read<T>(kind: 'web' | 'native', value: string | undefined): T {
    try {
      return this.jwtService.verify(value ?? '', {
        secret: this.secret(kind),
        algorithms: ['HS256'],
      }) as T;
    } catch {
      throw invalidState();
    }
  }

  /** A key of its own per purpose, so these values can never pass as session tokens (or as each other). */
  private secret(kind: 'web' | 'native'): string {
    const base = this.config.get<string>('JWT_ACCESS_SECRET');
    if (!base) throw new Error('JWT_ACCESS_SECRET is not set');
    return createHmac('sha256', base)
      .update(`apple-sign-in:${kind}`)
      .digest('hex');
  }
}

function random(): string {
  return randomBytes(32).toString('base64url');
}

function invalidState(): UnauthorizedException {
  return new UnauthorizedException({
    code: 'APPLE_STATE_INVALID',
    message: 'The sign-in attempt expired, please try again',
  });
}
