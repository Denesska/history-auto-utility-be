import { Injectable } from '@nestjs/common';
import { PassportStrategy } from '@nestjs/passport';
import { Strategy, VerifyCallback } from 'passport-google-oauth20';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../../prisma/prisma.service';
import { User } from '@prisma/client';
import { APPLE_ACCOUNT_PREFIX } from './apple/apple-account.service';

@Injectable()
export class GoogleStrategy extends PassportStrategy(Strategy, 'google') {
  constructor(
    private configService: ConfigService,
    private prisma: PrismaService,
  ) {
    super({
      clientID: configService.get<string>('GOOGLE_CLIENT_ID'),
      clientSecret: configService.get<string>('GOOGLE_CLIENT_SECRET'),
      callbackURL: `${configService.get<string>('API_BASE_URL')}/api/auth/google/redirect`,
      scope: ['email', 'profile', 'openid'],
      accessType: 'offline',
      prompt: 'consent',
    } as any); // accessType/prompt aren't in passport-google-oauth20's StrategyOptions typings
  }

  async validate(
    accessToken: string,
    refreshToken: string,
    profile: any,
    done: VerifyCallback,
  ): Promise<any> {
    const { id: googleId, name, emails, photos } = profile;
    const email = emails[0].value;

    let user: User = await this.prisma.user.findUnique({
      where: { google_id: googleId },
    });

    // An account first created through Sign in with Apple has no Google id yet; the update below fills the rest.
    if (
      !user &&
      (await this.adoptAppleAccount(googleId, email, emails[0].verified))
    ) {
      user = await this.prisma.user.update({
        where: { google_id: googleId },
        data: {
          first_name: name.givenName,
          last_name: name.familyName,
          picture: photos[0].value,
          refresh_token: refreshToken,
        },
      });
    } else if (!user) {
      user = await this.prisma.user.create({
        data: {
          google_id: googleId,
          email,
          first_name: name.givenName,
          last_name: name.familyName,
          picture: photos[0].value,
          refresh_token: refreshToken,
        },
      });
    } else {
      user = await this.prisma.user.update({
        where: { google_id: googleId },
        data: {
          email,
          first_name: name.givenName,
          last_name: name.familyName,
          picture: photos[0].value,
          refresh_token: refreshToken,
        },
      });
    }
    done(null, user);
  }

  /**
   * Same person, second provider: an Apple-only account (its email was verified by Apple) with the
   * email Google has verified becomes a Google account and keeps `apple_sub`, so both sign-ins work.
   * Its `google_id` changes, which ends the sessions it already had.
   */
  private async adoptAppleAccount(
    googleId: string,
    email: string,
    verified: unknown,
  ): Promise<boolean> {
    if (verified !== true && verified !== 'true') return false;
    const matches = await this.prisma.user.findMany({
      where: {
        email: { equals: email, mode: 'insensitive' },
        google_id: { startsWith: APPLE_ACCOUNT_PREFIX },
        disabled_at: null,
      },
      take: 2,
    });
    if (matches.length !== 1) return false;
    await this.prisma.user.update({
      where: { id: matches[0].id },
      data: { google_id: googleId, email },
    });
    return true;
  }
}
