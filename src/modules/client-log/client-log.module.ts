// TEMPORARY dev-only debug logging — remove after the trips photo-reload investigation (2026-12)
import { Module } from '@nestjs/common';
import { ClientLogController } from './client-log.controller';

@Module({ controllers: [ClientLogController] })
export class ClientLogModule {}
