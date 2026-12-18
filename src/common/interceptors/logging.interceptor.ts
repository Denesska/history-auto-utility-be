import {
  Injectable,
  NestInterceptor,
  ExecutionContext,
  CallHandler,
} from '@nestjs/common';
import { Observable, throwError } from 'rxjs';
import { tap, catchError } from 'rxjs/operators';
import { logSafeUrl } from '../logging/log-safe-url';

/**
 * Request / response lines for the server logs. Never logs request bodies (they hold personal data: trip
 * places and GPS coordinates, documents, contract parties, ...) and never the query of `geo/*` routes
 * (coordinates, place searches) — see `logSafeUrl` and the privacy policy's server-log promise.
 */
@Injectable()
export class LoggingInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<any> {
    const request = context.switchToHttp().getRequest();
    const method = request.method;
    const url = logSafeUrl(request.url);
    const now = Date.now();

    console.log(`Incoming Request: ${method} ${url}`);

    return next.handle().pipe(
      tap(() =>
        console.log(
          `Outgoing Response: ${method} ${url} - ${Date.now() - now}ms`,
        ),
      ),
      catchError((err) => {
        const detail =
          typeof err.getResponse === 'function'
            ? err.getResponse()
            : err.message;
        console.error(
          `Error Response: ${method} ${url} - ${Date.now() - now}ms | ${JSON.stringify(detail)}`,
        );
        return throwError(() => err);
      }),
    );
  }
}
