import { Module } from '@nestjs/common';
import { PrismaModule } from '../../prisma/prisma.module';
import { AdminGuard } from '../admin/admin.guard';
import { NotificationsModule } from '../notifications/notifications.module';
import { AdminAppUpdatesController } from './admin-app-updates.controller';
import { AppUpdatesService } from './app-updates.service';
import { AppVersionController } from './app-version.controller';

@Module({
  imports: [PrismaModule, NotificationsModule],
  controllers: [AppVersionController, AdminAppUpdatesController],
  providers: [AppUpdatesService, AdminGuard],
})
export class AppVersionModule {}
