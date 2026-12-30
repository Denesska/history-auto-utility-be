import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createPrivateKey } from 'crypto';
import { FieldEncryptionService } from '../../../common/crypto/field-encryption.service';

export const APPLE_ISSUER = 'https://appleid.apple.com';

/** Credentials that identify this developer team to Apple's token endpoints. */
export interface AppleCredentials {
  teamId: string;
  keyId: string;
  privateKey: string;
}

/**
 * "Sign in with Apple" configuration, read from the environment only. Anything missing or unusable
 * switches the affected flow off (hidden button, 404 endpoints) instead of failing at startup, so the
 * code can be deployed before the Apple side is set up.
 *
 * The field-encryption key is part of the requirement: without it the refresh token needed to revoke
 * access on account deletion (an Apple requirement) could not be stored.
 */
@Injectable()
export class AppleConfig {
  private readonly logger = new Logger(AppleConfig.name);
  readonly credentials: AppleCredentials | null;

  constructor(
    private readonly config: ConfigService,
    encryption: FieldEncryptionService,
  ) {
    this.credentials = this.loadCredentials(encryption);
  }

  private read(name: string): string {
    return this.config.get<string>(name)?.trim() ?? '';
  }

  private loadCredentials(
    encryption: FieldEncryptionService,
  ): AppleCredentials | null {
    const teamId = this.read('APPLE_TEAM_ID');
    const keyId = this.read('APPLE_KEY_ID');
    // A .p8 key pasted on one line keeps its line breaks as literal "\n".
    const privateKey = this.read('APPLE_PRIVATE_KEY').replace(/\\n/g, '\n');
    if (!teamId || !keyId || !privateKey) return null;

    try {
      if (createPrivateKey(privateKey).asymmetricKeyType !== 'ec')
        throw new Error('not an EC key');
    } catch {
      this.logger.warn(
        'APPLE_PRIVATE_KEY is not a usable .p8 key — Sign in with Apple is disabled.',
      );
      return null;
    }
    if (!encryption.isConfigured()) {
      this.logger.warn(
        'CONTRACT_ENCRYPTION_KEY is missing — Sign in with Apple is disabled.',
      );
      return null;
    }
    return { teamId, keyId, privateKey };
  }

  /** Audience of the identity tokens issued to the native iOS app (its bundle id); null when off. */
  get nativeClientId(): string | null {
    return this.credentials ? this.read('APPLE_BUNDLE_ID') || null : null;
  }

  /** Services ID and return URL of the browser redirect flow (web, Android); null when off. */
  get web(): { clientId: string; redirectUri: string } | null {
    const clientId = this.read('APPLE_SERVICES_ID');
    const apiBaseUrl = this.read('API_BASE_URL').replace(/\/+$/, '');
    if (!this.credentials || !clientId || !apiBaseUrl) return null;
    return { clientId, redirectUri: `${apiBaseUrl}/api/auth/apple/callback` };
  }

  requireNativeClientId(): string {
    const clientId = this.nativeClientId;
    if (!clientId) throw appleNotConfigured();
    return clientId;
  }

  requireWeb(): { clientId: string; redirectUri: string } {
    const web = this.web;
    if (!web) throw appleNotConfigured();
    return web;
  }
}

export function appleNotConfigured(): NotFoundException {
  return new NotFoundException({
    code: 'APPLE_SIGN_IN_NOT_CONFIGURED',
    message: 'Sign in with Apple is not available',
  });
}
