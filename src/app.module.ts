import { Logger, MiddlewareConsumer, Module, NestModule } from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { ScheduleModule } from '@nestjs/schedule';
import { CarModule } from './modules/car/car.module';
import { CarAccessModule } from './modules/car-access/car-access.module';
import { PrismaModule } from './prisma/prisma.module';
import { MaintenanceRecordModule } from './modules/maintenance-record/maintenance-record.module';
import { DocumentModule } from './modules/document/document.module';
import { SaleContractModule } from './modules/sale-contract/sale-contract.module';
import { ConfigModule } from '@nestjs/config';
import { AuthModule } from './modules/auth/auth.module';
import { VehicleCatalogModule } from './modules/vehicle-catalog/vehicle-catalog.module';
import { BlogModule } from './modules/blog/blog.module';
import { AppVersionModule } from './modules/app-version/app-version.module';
import { UploadModule } from './modules/upload/upload.module';
import { UserSettingsModule } from './modules/user-settings/user-settings.module';
import { BootstrapModule } from './modules/bootstrap/bootstrap.module';
import { CarDeadlineOrderModule } from './modules/car-deadline-order/car-deadline-order.module';
import { CarMaintenanceSettingsModule } from './modules/car-maintenance-settings/car-maintenance-settings.module';
import { CarMaintenanceProfilesModule } from './modules/car-maintenance-profiles/car-maintenance-profiles.module';
import { NotificationsModule } from './modules/notifications/notifications.module';
import { DocumentRemindersModule } from './modules/document-reminders/document-reminders.module';
import { ReminderSnoozeModule } from './modules/reminder-snooze/reminder-snooze.module';
import { MaintenanceRemindersModule } from './modules/maintenance-reminders/maintenance-reminders.module';
import { CarNoteModule } from './modules/car-note/car-note.module';
import { CarWishModule } from './modules/car-wish/car-wish.module';
import { NavRelayModule } from './modules/nav-relay/nav-relay.module';
import { CockpitProfileModule } from './modules/cockpit-profile/cockpit-profile.module';
import { ActivityModule } from './modules/activity/activity.module';
import { AdminModule } from './modules/admin/admin.module';
import { VehicleSilhouetteModule } from './modules/vehicle-silhouette/vehicle-silhouette.module';
import { OrganizationModule } from './modules/organization/organization.module';
import { BusinessAccessModule } from './modules/business-access/business-access.module';
import { SupplierModule } from './modules/supplier/supplier.module';
import { DriverAssignmentModule } from './modules/driver-assignment/driver-assignment.module';
import { FleetCostModule } from './modules/fleet-cost/fleet-cost.module';
import { ContextEnforcementInterceptor, RequestContextMiddleware } from './common/context';
import { FeatureEnforcementInterceptor, FeaturesModule } from './common/features';
import { LegalEnforcementInterceptor, LegalModule } from './modules/legal';
import { AccountModule } from './modules/account/account.module';
import { AiUsageModule } from './modules/ai-usage/ai-usage.module';
import { TripModule } from './modules/trip/trip.module';
import { TripReceiptModule } from './modules/trip-receipt/trip-receipt.module';
import { TripStoryModule } from './modules/trip-story/trip-story.module';
import { GeoModule } from './modules/geo/geo.module';
import { ClientLogModule } from './modules/client-log/client-log.module'; // TEMPORARY dev-only debug logging

@Module({
  imports: [
    // CarAccessModule must be before CarModule so GET /car/shared resolves before GET /car/:id
    CarAccessModule,
    // 3-segment route (/car/:carId/deadline-order), so it can't collide with CarModule's /car/:id
    CarDeadlineOrderModule,
    // Same reasoning: /car/:carId/maintenance-settings is a 3+-segment route.
    CarMaintenanceSettingsModule,
    // Same reasoning: /car/:carId/maintenance-profiles is a 3+-segment route.
    CarMaintenanceProfilesModule,
    CarModule,
    VehicleCatalogModule,
    PrismaModule,
    MaintenanceRecordModule,
    DocumentModule,
    SaleContractModule,
    BlogModule,
    AppVersionModule,
    UploadModule,
    UserSettingsModule,
    BootstrapModule,
    NotificationsModule,
    DocumentRemindersModule,
    MaintenanceRemindersModule,
    ReminderSnoozeModule,
    CarNoteModule,
    CarWishModule,
    NavRelayModule,
    CockpitProfileModule,
    ActivityModule,
    AdminModule,
    VehicleSilhouetteModule,
    BusinessAccessModule,
    OrganizationModule,
    FeaturesModule,
    SupplierModule,
    DriverAssignmentModule,
    FleetCostModule,
    LegalModule,
    AccountModule,
    AiUsageModule,
    TripModule,
    TripReceiptModule,
    TripStoryModule,
    GeoModule,
    ClientLogModule, // TEMPORARY dev-only debug logging (404 in production)
    ConfigModule.forRoot({
      isGlobal: true,
      envFilePath: process.env.ENV_FILE ?? '.env',
    }),
    AuthModule,
    ScheduleModule.forRoot(),
  ],
  controllers: [],
  providers: [
    Logger,
    // Enforces @Scope(...) on every authenticated route. An interceptor, not an
    // APP_GUARD: global guards run before the per-controller JwtAuthGuard, so
    // req.user would not exist yet. See ContextEnforcementInterceptor.
    { provide: APP_INTERCEPTOR, useClass: ContextEnforcementInterceptor },
    // Enforces GDPR terms/privacy acceptance (@SkipLegalConsent() exempts a route). Independent
    // of context/feature checks, but kept after the context interceptor for the same "req.user
    // must already be known" reasoning.
    { provide: APP_INTERCEPTOR, useClass: LegalEnforcementInterceptor },
    // Must stay AFTER the context interceptor: enforces @Feature(...) on the verified context.
    { provide: APP_INTERCEPTOR, useClass: FeatureEnforcementInterceptor },
  ],
  exports: [Logger],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    // Makes the request (and thus its session context) reachable from services via AsyncLocalStorage.
    consumer.apply(RequestContextMiddleware).forRoutes('{*splat}');
  }
}

