import { ExceptionFilter, Catch, ArgumentsHost, HttpException, HttpStatus, Logger } from '@nestjs/common';
import { Request, Response } from 'express';
import { logSafeUrl } from '../logging/log-safe-url';

@Catch()
export class HttpExceptionFilter implements ExceptionFilter {
    private readonly logger = new Logger('ExceptionFilter');

    catch(exception: unknown, host: ArgumentsHost) {
        const ctx = host.switchToHttp();
        const request = ctx.getRequest<Request>();
        const response = ctx.getResponse<Response>();

        if (exception instanceof HttpException) {
            const status = exception.getStatus();
            const exceptionResponse = exception.getResponse() as any;
            response.status(status).json({
                statusCode: status,
                timestamp: new Date().toISOString(),
                path: request.url,
                message: exceptionResponse?.message ?? exception.message,
                error: exceptionResponse?.error ?? 'Error',
                ...(exceptionResponse?.code ? { code: exceptionResponse.code } : {}),
                // Limit errors (AI_QUOTA_EXCEEDED, JOURNAL_GENERATION_LIMIT): which limit, and when it lifts.
                ...(exceptionResponse?.reason ? { reason: exceptionResponse.reason } : {}),
                ...(exceptionResponse?.retryAt ? { retryAt: exceptionResponse.retryAt } : {}),
                // Structured detail for coded errors, e.g. ACCOUNT_OWNS_ORGANIZATION.
                ...(exceptionResponse?.organizations ? { organizations: exceptionResponse.organizations } : {}),
            });
        } else {
            this.logger.error(`Unhandled exception on ${request.method} ${logSafeUrl(request.url)}`, exception instanceof Error ? exception.stack : String(exception));
            response.status(HttpStatus.INTERNAL_SERVER_ERROR).json({
                statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
                message: 'Internal server error',
            });
        }
    }
}
