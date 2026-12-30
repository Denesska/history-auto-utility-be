import { INestApplication } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import * as request from 'supertest';
import { ContextEnforcementInterceptor } from '../../common/context';
import { HttpExceptionFilter } from '../../common/filters/http-exception.filter';
import { PrismaService } from '../../prisma/prisma.service';
import { LegalEnforcementInterceptor } from '../legal';
import { HealthModule } from './health.module';

// Nest 12's external ESM imports are transpiled by the repository's Jest CJS
// bridge. Preserve the real Express app and supply only its default export.

jest.mock('express', () => {
  const actual = jest.requireActual('express');
  return Object.assign(actual, { default: actual });
});

describe('public readiness probe', () => {
  let app: INestApplication;
  const query = jest.fn();
  const prisma = { $queryRaw: query };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [HealthModule],
    })
      .overrideProvider(PrismaService)
      .useValue(prisma)
      .overrideProvider('DATABASE_URL')
      .useValue('postgresql://ci:ci@127.0.0.1:1/hau_ci?schema=public')
      .compile();
    app = moduleRef.createNestApplication();
    const reflector = moduleRef.get(Reflector);
    app.setGlobalPrefix('api');
    app.useGlobalInterceptors(
      new ContextEnforcementInterceptor(
        reflector,
        prisma as unknown as PrismaService,
      ),
      new LegalEnforcementInterceptor(reflector),
    );
    app.useGlobalFilters(new HttpExceptionFilter());
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
  });

  beforeEach(() => query.mockReset());

  it('returns only an uncached status when the DB query succeeds', async () => {
    query.mockResolvedValue([{ '?column?': 1 }]);
    await request(app.getHttpServer())
      .get('/api/health/ready')
      .expect(200)
      .expect('Cache-Control', 'no-store')
      .expect({ status: 'ok' });
    expect(query).toHaveBeenCalledTimes(1);
    expect(query.mock.calls[0][0][0]).toBe('SELECT 1');
  });

  it('returns a coarse uncached 503 on DB failure, then recovers', async () => {
    query.mockRejectedValueOnce(
      new Error('private database connection detail'),
    );
    await request(app.getHttpServer())
      .get('/api/health/ready')
      .expect(503)
      .expect('Cache-Control', 'no-store')
      .expect({ status: 'unavailable' });
    query.mockResolvedValueOnce([{ '?column?': 1 }]);
    await request(app.getHttpServer())
      .get('/api/health/ready')
      .expect(200)
      .expect({ status: 'ok' });
    expect(query).toHaveBeenCalledTimes(2);
  });
});
