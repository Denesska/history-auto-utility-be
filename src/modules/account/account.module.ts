import { Module } from '@nestjs/common';
import { PrismaModule } from '../../prisma/prisma.module';
import { CryptoModule } from '../../common/crypto/crypto.module';
import { StorageModule } from '../storage/storage.module';
import { AccountController } from './account.controller';
import { AccountService } from './account.service';
import { AppleModule } from '../auth/apple/apple.module';

@Module({
  imports: [PrismaModule, CryptoModule, StorageModule, AppleModule],
  controllers: [AccountController],
  providers: [AccountService],
})
export class AccountModule {}
