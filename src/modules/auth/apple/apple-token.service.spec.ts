import { FieldEncryptionService } from '../../../common/crypto/field-encryption.service';
import { AppleConfig } from './apple.config';
import { AppleTokenService } from './apple-token.service';
import { ecPrivatePem, fakeConfig, jwt } from './apple-test.util';

const ENV = {
  APPLE_TEAM_ID: 'TEAM000000',
  APPLE_KEY_ID: 'KEY0000000',
  APPLE_PRIVATE_KEY: ecPrivatePem().replace(/\n/g, '\\n'),
  APPLE_BUNDLE_ID: 'com.example.app',
  APPLE_SERVICES_ID: 'com.example.web',
  API_BASE_URL: 'https://api.example.test',
  CONTRACT_ENCRYPTION_KEY: Buffer.alloc(32, 1).toString('base64'),
};

const build = (env: Record<string, string>) => {
  const encryption = new FieldEncryptionService(fakeConfig(env));
  return { config: new AppleConfig(fakeConfig(env), encryption), encryption };
};

describe('AppleConfig', () => {
  it('enables both flows when everything is set', () => {
    const { config } = build(ENV);
    expect(config.nativeClientId).toBe('com.example.app');
    expect(config.web).toEqual({
      clientId: 'com.example.web',
      redirectUri: 'https://api.example.test/api/auth/apple/callback',
    });
  });

  it.each([
    'APPLE_TEAM_ID',
    'APPLE_KEY_ID',
    'APPLE_PRIVATE_KEY',
    'CONTRACT_ENCRYPTION_KEY',
  ])('is off without %s', (name) => {
    const { config } = build({ ...ENV, [name]: '' });
    expect(config.nativeClientId).toBeNull();
    expect(config.web).toBeNull();
    expect(() => config.requireWeb()).toThrow(
      'Sign in with Apple is not available',
    );
    expect(() => config.requireNativeClientId()).toThrow(
      'Sign in with Apple is not available',
    );
  });

  it('is off with a broken key, and each flow needs its own client id', () => {
    expect(
      build({ ...ENV, APPLE_PRIVATE_KEY: 'nonsense' }).config.credentials,
    ).toBeNull();
    expect(build({ ...ENV, APPLE_SERVICES_ID: '' }).config.web).toBeNull();
    expect(
      build({ ...ENV, APPLE_BUNDLE_ID: '' }).config.nativeClientId,
    ).toBeNull();
  });
});

describe('AppleTokenService', () => {
  const { config, encryption } = build(ENV);
  let fetchMock: jest.SpyInstance;
  let prisma: { user: { findUnique: jest.Mock; update: jest.Mock } };
  let service: AppleTokenService;

  beforeEach(() => {
    prisma = {
      user: {
        findUnique: jest.fn().mockResolvedValue({ apple_tokens: null }),
        update: jest.fn(),
      },
    };
    service = new AppleTokenService(config, jwt, encryption, prisma as any);
    fetchMock = jest.spyOn(global, 'fetch');
  });
  afterEach(() => fetchMock.mockRestore());

  const answer = (sub: string) =>
    new Response(
      JSON.stringify({
        refresh_token: 'refresh-1',
        id_token: jwt.sign({ sub }, { secret: 's' }),
      }),
    );

  it('stores the refresh token encrypted, keyed by client id', async () => {
    fetchMock.mockResolvedValue(answer('sub-1'));
    await service.storeFromCode(7, 'sub-1', 'com.example.app', 'code-1');

    const sent = new URLSearchParams(fetchMock.mock.calls[0][1].body);
    expect(fetchMock.mock.calls[0][0]).toBe(
      'https://appleid.apple.com/auth/token',
    );
    expect(sent.get('grant_type')).toBe('authorization_code');
    const secret = jwt.decode(sent.get('client_secret'), {
      complete: true,
    }) as any;
    expect(secret.header).toMatchObject({ alg: 'ES256', kid: 'KEY0000000' });
    expect(secret.payload).toMatchObject({
      iss: 'TEAM000000',
      sub: 'com.example.app',
      aud: 'https://appleid.apple.com',
    });

    const blob = prisma.user.update.mock.calls[0][0].data.apple_tokens;
    expect(blob).not.toContain('refresh-1');
    expect(encryption.decryptObject(blob)).toEqual({
      'com.example.app': 'refresh-1',
    });
  });

  it('stores nothing for a code of another person, and never throws', async () => {
    fetchMock
      .mockResolvedValueOnce(answer('someone-else'))
      .mockRejectedValueOnce(new Error('offline'));
    await service.storeFromCode(7, 'sub-1', 'com.example.app', 'code-1');
    await service.storeFromCode(7, 'sub-1', 'com.example.app', 'code-2');
    await service.storeFromCode(7, 'sub-1', 'com.example.app', undefined);
    expect(prisma.user.update).not.toHaveBeenCalled();
  });

  it('revokes every stored token and carries on after a failure', async () => {
    fetchMock
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(new Response(null, { status: 200 }));
    const blob = encryption.encryptObject({
      'com.example.app': 'a',
      'com.example.web': 'b',
    });
    await expect(service.revokeStored(7, blob)).resolves.toBeUndefined();
    expect(
      fetchMock.mock.calls.map((c) => [
        c[0],
        new URLSearchParams(c[1].body).get('token'),
      ]),
    ).toEqual([
      ['https://appleid.apple.com/auth/revoke', 'a'],
      ['https://appleid.apple.com/auth/revoke', 'b'],
    ]);
  });

  it('does not throw without tokens, with an unreadable blob or without configuration', async () => {
    await service.revokeStored(7, null);
    await service.revokeStored(7, 'not-a-blob');
    const off = new AppleTokenService(
      build({ ...ENV, APPLE_TEAM_ID: '' }).config,
      jwt,
      encryption,
      prisma as any,
    );
    await off.revokeStored(
      7,
      encryption.encryptObject({ 'com.example.app': 'a' }),
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
