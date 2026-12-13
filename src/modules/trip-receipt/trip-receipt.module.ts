import { Module } from '@nestjs/common';
import { AiUsageModule } from '../ai-usage/ai-usage.module';
import { TripReceiptController } from './trip-receipt.controller';
import { TripReceiptService } from './trip-receipt.service';

@Module({
    imports: [AiUsageModule],
    controllers: [TripReceiptController],
    providers: [TripReceiptService],
})
export class TripReceiptModule {}
