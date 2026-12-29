import { Injectable, Logger } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { PrismaService } from '../../../prisma/prisma.service';
import { FieldEncryptionService } from '../../../common/crypto/field-encryption.service';
import { APPLE_ISSUER, AppleConfig } from './apple.config';

/** Apple client id (bundle id or Services ID) -> refresh token issued to it. */
type StoredTokens = Record<string, string>;

/**
 * Apple's `/auth/token` and `/auth/revoke`. The only use of the tokens is revocation when the account
 * is deleted, so nothing here may ever fail a login or a deletion.
 */
@Injectable()
export class AppleTokenService {
  private readonly logger = new Logger(AppleTokenService.name);

  constructor(
    private readonly appleConfig: AppleConfig,
    private readonly jwtService: JwtService,
    private readonly encryption: FieldEncryptionService,
    private readonly prisma: PrismaService,
  ) {}

  /** Exchanges the single-use authorization code and keeps the refresh token, encrypted, on the user. */
  async storeFromCode(
    userId: number,
    sub: string,
    clientId: string,
    code: string | undefined,
    redirectUri?: string,
  ): Promise<void> {
    if (!code) {
      this.logger.warn(
        `Apple sign-in of user ${userId} came without an authorization code; nothing to revoke later`,
      );
      return;
    }
    try {
      const response = await this.post('token', clientId, {
        grant_type: 'authorization_code',
        code,
        ...(redirectUri ? { redirect_uri: redirectUri } : {}),
      });
      const body = (await response.json()) as {
        refresh_token?: string;
        id_token?: string;
        error?: string;
      };
      if (!response.ok || !body.refresh_token) {
        throw new Error(`HTTP ${response.status} ${body.error ?? ''}`.trim());
      }
      // Received directly from Apple over TLS; only make sure the code belonged to the same person.
      const owner = (
        this.jwtService.decode(body.id_token ?? '') as { sub?: string } | null
      )?.sub;
      if (owner !== sub) {
        throw new Error(
          'the authorization code belongs to another Apple account',
        );
      }

      const user = await this.prisma.user.findUnique({
        where: { id: userId },
        select: { apple_tokens: true },
      });
      const tokens = {
        ...this.read(user?.apple_tokens),
        [clientId]: body.refresh_token,
      };
      await this.prisma.user.update({
        where: { id: userId },
        data: { apple_tokens: this.encryption.encryptObject(tokens) },
      });
    } catch (error) {
      this.logger.error(
        `Could not obtain the Apple refresh token of user ${userId}: ${(error as Error).message}`,
      );
    }
  }

  /** Revokes every stored token of a deleted account. Never throws. */
  async revokeStored(
    userId: number,
    blob: string | null | undefined,
  ): Promise<void> {
    const tokens = Object.entries(this.read(blob));
    if (tokens.length === 0 || !this.appleConfig.credentials) {
      this.logger.error(
        `Account ${userId}: Apple tokens NOT revoked (${tokens.length === 0 ? 'none stored or unreadable' : 'Apple is not configured'})`,
      );
      return;
    }
    for (const [clientId, token] of tokens) {
      try {
        const response = await this.post('revoke', clientId, {
          token,
          token_type_hint: 'refresh_token',
        });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        this.logger.log(
          `Account ${userId}: Apple token revoked for ${clientId}`,
        );
      } catch (error) {
        this.logger.error(
          `Account ${userId}: Apple token revocation failed for ${clientId}: ${(error as Error).message}`,
        );
      }
    }
  }

  private read(blob: string | null | undefined): StoredTokens {
    if (!blob) return {};
    try {
      return this.encryption.decryptObject<StoredTokens>(blob);
    } catch (error) {
      this.logger.error(
        `Stored Apple tokens cannot be decrypted: ${(error as Error).message}`,
      );
      return {};
    }
  }

  private post(
    endpoint: 'token' | 'revoke',
    clientId: string,
    params: Record<string, string>,
  ): Promise<Response> {
    return fetch(`${APPLE_ISSUER}/auth/${endpoint}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: clientId,
        client_secret: this.clientSecret(clientId),
        ...params,
      }).toString(),
      signal: AbortSignal.timeout(10_000),
    });
  }

  /** Apple's "client secret" is a short-lived ES256 JWT signed with the team's .p8 key. */
  private clientSecret(clientId: string): string {
    const credentials = this.appleConfig.credentials;
    if (!credentials) throw new Error('Sign in with Apple is not configured');
    return this.jwtService.sign(
      {},
      {
        privateKey: credentials.privateKey,
        algorithm: 'ES256',
        keyid: credentials.keyId,
        issuer: credentials.teamId,
        subject: clientId,
        audience: APPLE_ISSUER,
        expiresIn: 5 * 60,
      },
    );
  }
}
