import { ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { of } from 'rxjs';
import { ContextEnforcementInterceptor } from '../../common/context';
import { PrismaService } from '../../prisma/prisma.service';
import { AdminGuard } from '../admin/admin.guard';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { LegalEnforcementInterceptor } from '../legal';
import { AdminAppUpdatesController } from './admin-app-updates.controller';
import { AppVersionController } from './app-version.controller';
import { OptionalJwtAuthGuard } from './optional-jwt-auth.guard';

const context = (cls: object, handler: object, user: unknown) =>
  ({
    getType: () => 'http',
    getClass: () => cls,
    getHandler: () => handler,
    switchToHttp: () => ({ getRequest: () => ({ user, params: {} }) }),
  }) as unknown as ExecutionContext;

describe('app update routes: who may call them', () => {
  it('protects every admin route with a session and the admin flag', () => {
    expect(
      Reflect.getMetadata('__guards__', AdminAppUpdatesController),
    ).toEqual([JwtAuthGuard, AdminGuard]);
  });

  it.each([[{ is_admin: false }], [null]])(
    'refuses a non-admin (%o)',
    async (row) => {
      const guard = new AdminGuard({
        user: { findUnique: jest.fn(async () => row) },
      } as unknown as PrismaService);
      await expect(
        guard.canActivate(
          context(AdminAppUpdatesController, () => null, { id: 2 }),
        ),
      ).rejects.toThrow('Forbidden');
    },
  );

  it('lets the update check through without a session', () => {
    const guard = new OptionalJwtAuthGuard();
    expect(
      guard.handleRequest(new Error('jwt expired'), false),
    ).toBeUndefined();
    expect(guard.handleRequest(null, { id: 7 })).toEqual({ id: 7 });
    expect(
      Reflect.getMetadata('__guards__', AppVersionController.prototype.check),
    ).toEqual([OptionalJwtAuthGuard]);
  });

  it('never blocks the check on terms acceptance or session context', async () => {
    const reflector = new Reflector();
    const next = { handle: () => of('passed') };
    // Terms not accepted, business session without an organization: the strictest case.
    const user = { id: 7, ctx: { type: 'business', orgId: null } };
    const ctx = context(
      AppVersionController,
      AppVersionController.prototype.check,
      user,
    );

    expect(() =>
      new LegalEnforcementInterceptor(reflector).intercept(ctx, next),
    ).not.toThrow();
    await expect(
      new ContextEnforcementInterceptor(
        reflector,
        {} as PrismaService,
      ).intercept(ctx, next),
    ).resolves.toBeDefined();
  });
});
