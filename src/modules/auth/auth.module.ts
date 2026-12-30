import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { AuthService } from './auth.service';
import { GoogleStrategy } from './google.strategy';
import { AuthController } from './auth.controller';
import { PrismaService } from '../../prisma/prisma.service';
import { JwtStrategy } from './jwt.strategy';
import { LegalModule } from '../legal/legal.module';
import { AuthSessionService } from './auth-session.service';
import { AppleModule } from './apple/apple.module';
import { AppleAuthController } from './apple/apple-auth.controller';
import { AppleAccountService } from './apple/apple-account.service';
import { AppleStateService } from './apple/apple-state.service';

@Module({
  imports: [
    LegalModule,
    AppleModule,
    JwtModule.registerAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (configService: ConfigService) => ({
        secret: configService.get<string>('JWT_ACCESS_SECRET'),
        signOptions: { expiresIn: '15m' },
      }),
    }),
    ConfigModule,
  ],
  providers: [
    AuthService,
    AuthSessionService,
    AppleAccountService,
    AppleStateService,
    GoogleStrategy,
    PrismaService,
    JwtStrategy,
  ],
  controllers: [AuthController, AppleAuthController],
  exports: [AuthService, JwtModule],
})
export class AuthModule {}
