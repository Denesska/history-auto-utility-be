import { Module, forwardRef } from '@nestjs/common';
import { PrismaModule } from '../../prisma/prisma.module';
import { StorageModule } from '../storage/storage.module';
import { CarAccessModule } from '../car-access/car-access.module';
import { ExchangeRateModule } from '../exchange-rate/exchange-rate.module';
import { UploadModule } from '../upload/upload.module';
import { MaintenanceRecordModule } from '../maintenance-record/maintenance-record.module';
import { MailModule } from '../mail/mail.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { TripAccessController } from './trip-access.controller';
import { TripAccessService } from './trip-access.service';
import { TripController } from './trip.controller';
import { TripService } from './trip.service';
import { DocumentModule } from '../document/document.module';
import { TripVignetteService } from './trip-vignette.service';
import { TripFuelSyncService } from './trip-fuel-sync.service';
import { ExpenseDuplicateService } from './expense-duplicate.service';

// MaintenanceRecordModule imports this module back (Istoric -> trip sync), hence forwardRef on both sides.
@Module({
  imports: [
    PrismaModule,
    StorageModule,
    CarAccessModule,
    ExchangeRateModule,
    UploadModule,
    DocumentModule,
    MailModule,
    NotificationsModule,
    forwardRef(() => MaintenanceRecordModule),
  ],
  // TripAccessController first: its static `trip/shared` must win over TripController's `trip/:id`.
  controllers: [TripAccessController, TripController],
  providers: [
    TripAccessService,
    TripService,
    TripFuelSyncService,
    ExpenseDuplicateService,
    TripVignetteService,
  ],
  exports: [
    TripService,
    TripAccessService,
    TripFuelSyncService,
    ExpenseDuplicateService,
  ],
})
export class TripModule {}
