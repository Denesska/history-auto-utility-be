import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { JwtModule } from '@nestjs/jwt';
import { CryptoModule } from '../../../common/crypto/crypto.module';
import { PrismaModule } from '../../../prisma/prisma.module';
import { AppleConfig } from './apple.config';
import { AppleTokenService } from './apple-token.service';
import { AppleTokenVerifier } from './apple-token.verifier';

/** Apple-side building blocks, shared by login (AuthModule) and account deletion (AccountModule). */
@Module({
  // Its own JwtModule without defaults: every call passes its key and algorithm explicitly.
  imports: [ConfigModule, CryptoModule, PrismaModule, JwtModule.register({})],
  providers: [AppleConfig, AppleTokenVerifier, AppleTokenService],
  exports: [AppleConfig, AppleTokenVerifier, AppleTokenService],
})
export class AppleModule {}
