import { Module, forwardRef } from '@nestjs/common';
import { PrismaModule } from '../../prisma/prisma.module';
import { StorageModule } from '../storage/storage.module';
import { CarAccessModule } from '../car-access/car-access.module';
import { ExchangeRateModule } from '../exchange-rate/exchange-rate.module';
import { UploadModule } from '../upload/upload.module';
import { MaintenanceRecordModule } from '../maintenance-record/maintenance-record.module';
import { TripController } from './trip.controller';
import { TripService } from './trip.service';
import { TripFuelSyncService } from './trip-fuel-sync.service';

// MaintenanceRecordModule imports this module back (Istoric -> trip sync), hence forwardRef on both sides.
@Module({
  imports: [PrismaModule, StorageModule, CarAccessModule, ExchangeRateModule, UploadModule, forwardRef(() => MaintenanceRecordModule)],
  controllers: [TripController],
  providers: [TripService, TripFuelSyncService],
  exports: [TripService, TripFuelSyncService],
})
export class TripModule {}
