import { IOS_APP_URL_SCHEME, mobileReturnBase } from './auth.constants';

describe('mobileReturnBase', () => {
  it('maps the iOS Capacitor origin to the custom URL scheme (three slashes once a path is appended)', () => {
    expect(IOS_APP_URL_SCHEME).toBe('ro.denhau.hau');
    expect(
      `${mobileReturnBase('capacitor://localhost')}/auth/token?token=abc`,
    ).toBe('ro.denhau.hau:///auth/token?token=abc');
  });

  it('leaves the Android origin unchanged', () => {
    expect(
      `${mobileReturnBase('https://localhost')}/auth/token?token=abc`,
    ).toBe('https://localhost/auth/token?token=abc');
  });

  it('leaves web origins unchanged', () => {
    expect(mobileReturnBase('https://app.denhau.ro')).toBe(
      'https://app.denhau.ro',
    );
    expect(mobileReturnBase('http://localhost:4200')).toBe(
      'http://localhost:4200',
    );
  });
});
