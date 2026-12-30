/** Test-only helpers: locally generated keys and Apple-shaped tokens. No real Apple values. */
import { JwtService } from '@nestjs/jwt';
import { generateKeyPairSync } from 'crypto';
import { ConfigService } from '@nestjs/config';

export const jwt = new JwtService({});

export function rsaKey(kid: string) {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
  });
  return {
    jwk: { ...publicKey.export({ format: 'jwk' }), kid },
    privatePem: privateKey.export({ type: 'pkcs8', format: 'pem' }) as string,
    kid,
  };
}

export function ecPrivatePem(): string {
  return generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({
    type: 'pkcs8',
    format: 'pem',
  }) as string;
}

export function identityToken(
  key: { privatePem: string; kid: string },
  claims: Record<string, unknown> = {},
  options: Record<string, unknown> = {},
): string {
  const payload: Record<string, unknown> = {
    iss: 'https://appleid.apple.com',
    aud: 'com.example.app',
    sub: 'apple-sub-1',
    nonce: 'n-1',
    email: 'ana@example.com',
    email_verified: 'true',
    exp: Math.floor(Date.now() / 1000) + 300,
    ...claims,
  };
  // `undefined` means "leave the claim out" (the signer rejects an undefined `exp`).
  for (const name of Object.keys(payload))
    if (payload[name] === undefined) delete payload[name];
  return jwt.sign(payload, {
    privateKey: key.privatePem,
    algorithm: 'RS256',
    keyid: key.kid,
    ...options,
  });
}

export function fakeConfig(values: Record<string, string>): ConfigService {
  return { get: (name: string) => values[name] } as unknown as ConfigService;
}
