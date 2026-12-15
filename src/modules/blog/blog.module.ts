import { Module } from '@nestjs/common';
import { BlogController } from './blog.controller';
import { BlogService } from './blog.service';
import { BlogSeriesService } from './blog-series.service';
import { BlogAccessService } from './blog-access.service';
import { JournalAiClient } from './ai/journal-ai.client';
import { JournalQuotaService } from './ai/journal-quota.service';
import { JournalAssistService } from './ai/journal-assist.service';
import { PrismaModule } from '../../prisma/prisma.module';
import { StorageModule } from '../storage/storage.module';

@Module({
  imports: [PrismaModule, StorageModule],
  controllers: [BlogController],
  providers: [
    BlogService,
    BlogSeriesService,
    BlogAccessService,
    JournalAiClient,
    JournalQuotaService,
    JournalAssistService,
  ],
  exports: [BlogService, JournalAiClient, JournalQuotaService],
})
export class BlogModule {}
