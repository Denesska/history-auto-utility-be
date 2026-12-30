import { AppleTokenVerifier } from './apple-token.verifier';
import { identityToken, jwt, rsaKey } from './apple-test.util';

describe('AppleTokenVerifier', () => {
  const key = rsaKey('k1');
  const other = rsaKey('k1'); // same key id, different key pair
  let verifier: AppleTokenVerifier;
  let fetchMock: jest.SpyInstance;

  const verify = (token: string, nonce = 'n-1') =>
    verifier.verify(token, 'com.example.app', nonce);
  const rejected = { response: { code: 'APPLE_TOKEN_INVALID' } };

  beforeEach(() => {
    verifier = new AppleTokenVerifier(jwt);
    fetchMock = jest
      .spyOn(global, 'fetch')
      .mockImplementation(
        async () => new Response(JSON.stringify({ keys: [key.jwk] })),
      );
  });
  afterEach(() => fetchMock.mockRestore());

  it('accepts a valid token and downloads the keys once', async () => {
    await expect(verify(identityToken(key))).resolves.toEqual({
      sub: 'apple-sub-1',
      email: 'ana@example.com',
      emailVerified: true,
    });
    await verify(identityToken(key));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe(
      'https://appleid.apple.com/auth/keys',
    );
  });

  it('reads a token without email, and an unverified email', async () => {
    await expect(
      verify(
        identityToken(key, { email: undefined, email_verified: undefined }),
      ),
    ).resolves.toMatchObject({ email: null });
    await expect(
      verify(identityToken(key, { email_verified: false })),
    ).resolves.toMatchObject({ emailVerified: false });
  });

  it.each([
    ['wrong signature', () => identityToken(other)],
    ['wrong issuer', () => identityToken(key, { iss: 'https://evil.example' })],
    ['wrong audience', () => identityToken(key, { aud: 'com.example.other' })],
    [
      'expired',
      () => identityToken(key, { exp: Math.floor(Date.now() / 1000) - 10 }),
    ],
    ['no expiry', () => identityToken(key, { exp: undefined })],
    ['unknown key id', () => identityToken({ ...key, kid: 'nope' })],
    [
      'HMAC instead of RS256',
      () => jwt.sign({ sub: 'x', nonce: 'n-1' }, { secret: 's', keyid: 'k1' }),
    ],
    ['not a token', () => 'garbage'],
  ])('rejects: %s', async (_name, token) => {
    await expect(verify(token())).rejects.toMatchObject(rejected);
  });

  it('rejects a wrong or empty nonce', async () => {
    await expect(verify(identityToken(key), 'another')).rejects.toMatchObject(
      rejected,
    );
    await expect(
      verify(identityToken(key, { nonce: undefined }), ''),
    ).rejects.toMatchObject(rejected);
  });

  it('rejects cleanly when Apple cannot be reached', async () => {
    fetchMock.mockRejectedValue(new Error('offline'));
    await expect(verify(identityToken(key))).rejects.toMatchObject(rejected);
  });
});
