import { Injectable, Logger, Module, OnModuleInit } from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';
import type { FastifyInstance } from 'fastify';
import { registerAuthRoutes } from '../domain/web/routes/auth';
import { registerRemindersRoutes } from '../domain/web/routes/reminders';
import { registerTeamsRoutes } from '../domain/web/routes/teams';
import { registerUsersRoutes } from '../domain/web/routes/users';
import { registerDeliveriesRoutes } from '../domain/web/routes/deliveries';
import { registerNotificationsRoutes } from '../domain/web/routes/notifications';
import { registerOpsRoutes } from '../domain/web/routes/ops';
import { registerApiKeysRoutes } from '../domain/web/routes/api-keys';
import { registerHolidaysRoutes } from '../domain/web/routes/holidays';
import { registerLeavesRoutes } from '../domain/web/routes/leaves';
import { registerAnalyticsRoutes } from '../domain/web/routes/analytics';
import { registerWaRoutes } from '../domain/web/routes/wa';
import { PrismaService } from '../prisma/prisma.module';

/**
 * Registers domain Fastify `/api/v1/*` route modules on the Nest Fastify instance.
 * Preserves existing handler behavior while Nest owns the HTTP lifecycle.
 */
@Injectable()
export class WebRoutesBootstrap implements OnModuleInit {
  private readonly log = new Logger(WebRoutesBootstrap.name);

  constructor(
    private readonly httpAdapterHost: HttpAdapterHost,
    private readonly prisma: PrismaService,
  ) {}

  async onModuleInit(): Promise<void> {
    await this.prisma.connect();
    const instance = this.httpAdapterHost.httpAdapter.getInstance() as FastifyInstance;
    await registerAuthRoutes(instance);
    await registerRemindersRoutes(instance);
    await registerTeamsRoutes(instance);
    await registerUsersRoutes(instance);
    await registerDeliveriesRoutes(instance);
    await registerNotificationsRoutes(instance);
    await registerOpsRoutes(instance);
    await registerApiKeysRoutes(instance);
    await registerHolidaysRoutes(instance);
    await registerLeavesRoutes(instance);
    await registerAnalyticsRoutes(instance);
    await registerWaRoutes(instance);
    this.log.log('Registered /api/v1 domain routes on Nest Fastify');
  }
}

@Module({
  providers: [WebRoutesBootstrap],
})
export class WebRoutesModule {}
