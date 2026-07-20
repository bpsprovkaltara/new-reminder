import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { ScheduleModule } from '@nestjs/schedule';
import { BullModule } from '@nestjs/bullmq';
import { PrismaModule } from './prisma/prisma.module';
import { RedisModule } from './redis/redis.module';
import { HealthModule } from './health/health.module';
import { AuthModule } from './auth/auth.module';
import { WebRoutesModule } from './web-routes/web-routes.module';
import { WhatsAppModule } from './whatsapp/whatsapp.module';
import { QueuesModule } from './queues/queues.module';
import { SchedulerNestModule } from './scheduler/scheduler.module';
import { AppConfigService, loadEnvConfig } from './config/app-config.service';

export type ReminderRole = 'all' | 'web' | 'scheduler' | 'worker';

export function resolveRole(): ReminderRole {
  const r = (process.env.REMINDER_ROLE ?? 'all').toLowerCase();
  if (r === 'scheduler' || r === 'worker' || r === 'web') return r;
  return 'all';
}

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      load: [loadEnvConfig],
    }),
    PrismaModule,
    RedisModule,
    AuthModule,
    HealthModule,
  ],
  providers: [AppConfigService],
  exports: [AppConfigService],
})
export class CoreModule {}

@Module({
  imports: [
    CoreModule,
    WebRoutesModule,
    HealthModule,
  ],
})
export class WebAppModule {}

@Module({
  imports: [
    CoreModule,
    ScheduleModule.forRoot(),
    BullModule.forRootAsync({
      useFactory: () => {
        const url = process.env.REDIS_URL?.trim();
        if (!url) throw new Error('REDIS_URL is required');
        return { connection: { url, maxRetriesPerRequest: null } };
      },
    }),
    QueuesModule,
    SchedulerNestModule,
  ],
})
export class SchedulerAppModule {}

@Module({
  imports: [
    CoreModule,
    BullModule.forRootAsync({
      useFactory: () => {
        const url = process.env.REDIS_URL?.trim();
        if (!url) throw new Error('REDIS_URL is required');
        return { connection: { url, maxRetriesPerRequest: null } };
      },
    }),
    QueuesModule,
    WhatsAppModule,
  ],
})
export class WorkerAppModule {}

@Module({
  imports: [
    CoreModule,
    ScheduleModule.forRoot(),
    BullModule.forRootAsync({
      useFactory: () => {
        const url = process.env.REDIS_URL?.trim();
        if (!url) throw new Error('REDIS_URL is required');
        return { connection: { url, maxRetriesPerRequest: null } };
      },
    }),
    WebRoutesModule,
    QueuesModule,
    WhatsAppModule,
    SchedulerNestModule,
  ],
})
export class MonolithAppModule {}
