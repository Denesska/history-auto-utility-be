// TEMPORARY dev-only debug logging — remove after the trips photo-reload investigation (2026-12)
import { BadRequestException, Body, Controller, Logger, NotFoundException, Post, HttpCode } from '@nestjs/common';
import { Scope } from '../../common/context';

interface ClientLogEvent {
  t: number;
  type: string;
  data?: unknown;
}

const MAX_EVENTS = 200;
const MAX_BODY_CHARS = 64 * 1024;

/**
 * Unauthenticated on purpose (no JwtAuthGuard): events are sent while the page unloads, when the
 * token may be unavailable. 404 outside development so test/prod never accept it.
 */
@Controller('client-log')
@Scope('any')
export class ClientLogController {
  private readonly logger = new Logger('ClientLog');

  @Post()
  @HttpCode(204)
  receive(@Body() body: { sessionId?: unknown; events?: unknown }): void {
    if (process.env.NODE_ENV === 'production') throw new NotFoundException();
    const events = body?.events;
    if (typeof body?.sessionId !== 'string' || !Array.isArray(events)) throw new BadRequestException();
    if (events.length > MAX_EVENTS) throw new BadRequestException('too many events');
    const sid = body.sessionId.slice(0, 64);
    for (const e of events as ClientLogEvent[]) {
      let data = '';
      try {
        data = JSON.stringify(e?.data ?? null).slice(0, 1000);
      } catch {
        data = '"<unserializable>"';
      }
      const time = Number.isFinite(e?.t) ? new Date(e.t).toISOString() : '?';
      this.logger.log(`[client-log] ${sid} ${time} ${String(e?.type).slice(0, 64)} ${data}`);
    }
  }
}
