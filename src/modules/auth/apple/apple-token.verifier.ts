import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { createPublicKey, JsonWebKey } from 'crypto';
import { APPLE_ISSUER } from './apple.config';

const APPLE_KEYS_URL = `${APPLE_ISSUER}/auth/keys`;
const KEYS_TTL_MS = 60 * 60 * 1000;
/** Lower bound between two downloads, so tokens with made-up key ids can't make us hammer Apple. */
const KEYS_MIN_REFRESH_MS = 60 * 1000;

type AppleJwk = JsonWebKey & { kid: string };

export interface AppleIdentity {
  sub: string;
  email: string | null;
  emailVerified: boolean;
}

/** 400, not 401: a 401 would make the app try to refresh a session it doesn't have. */
export function appleTokenInvalid(): BadRequestException {
  return new BadRequestException({
    code: 'APPLE_TOKEN_INVALID',
    message: 'Invalid Apple identity token',
  });
}

/** Verifies Apple identity tokens: RS256 signature against Apple's JWKS, issuer, audience, expiry and nonce. */
@Injectable()
export class AppleTokenVerifier {
  private readonly logger = new Logger(AppleTokenVerifier.name);
  private keys: AppleJwk[] = [];
  private fetchedAt = 0;

  constructor(private readonly jwtService: JwtService) {}

  async verify(
    identityToken: string,
    audience: string,
    nonce: string,
  ): Promise<AppleIdentity> {
    let claims: Record<string, any>;
    try {
      const decoded = this.jwtService.decode(identityToken, {
        complete: true,
      }) as { header?: { kid?: string } } | null;
      const jwk = await this.findKey(decoded?.header?.kid);
      const publicKey = createPublicKey({ key: jwk, format: 'jwk' }).export({
        type: 'spki',
        format: 'pem',
      }) as string;
      claims = this.jwtService.verify(identityToken, {
        publicKey,
        algorithms: ['RS256'],
        issuer: APPLE_ISSUER,
        audience,
      });
    } catch (error) {
      // The reason only: a token is a credential and never goes to the log.
      this.logger.warn(
        `Apple identity token rejected: ${(error as Error).message}`,
      );
      throw appleTokenInvalid();
    }

    // jsonwebtoken only checks `exp` when it is present.
    if (
      !nonce ||
      claims['nonce'] !== nonce ||
      typeof claims['exp'] !== 'number' ||
      typeof claims['sub'] !== 'string' ||
      !claims['sub']
    ) {
      this.logger.warn(
        'Apple identity token rejected: nonce, expiry or subject',
      );
      throw appleTokenInvalid();
    }

    const email =
      typeof claims['email'] === 'string' ? claims['email'].trim() : '';
    return {
      sub: claims['sub'],
      email: email || null,
      // Apple sends the flag as a boolean or as the string "true".
      emailVerified:
        claims['email_verified'] === true ||
        claims['email_verified'] === 'true',
    };
  }

  private async findKey(kid: string | undefined): Promise<AppleJwk> {
    if (!kid) throw new Error('token has no key id');
    const age = Date.now() - this.fetchedAt;
    const known = this.keys.find((key) => key.kid === kid);
    if (known && age < KEYS_TTL_MS) return known;

    if (age >= KEYS_MIN_REFRESH_MS) {
      try {
        const response = await fetch(APPLE_KEYS_URL, {
          signal: AbortSignal.timeout(10_000),
        });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        this.keys = ((await response.json()) as { keys: AppleJwk[] }).keys;
        this.fetchedAt = Date.now();
      } catch (error) {
        this.logger.error(
          `Could not download Apple's public keys: ${(error as Error).message}`,
        );
      }
    }

    const key = this.keys.find((candidate) => candidate.kid === kid);
    if (!key) throw new Error('unknown key id');
    return key;
  }
}
