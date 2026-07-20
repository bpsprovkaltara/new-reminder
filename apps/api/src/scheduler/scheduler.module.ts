import { Injectable, Logger, Module, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.module';
import { startScheduler, stopScheduler } from '../domain/modules/scheduler';

@Injectable()
export class SchedulerService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger(SchedulerService.name);

  constructor(private readonly prisma: PrismaService) {}

  async onModuleInit(): Promise<void> {
    await this.prisma.connect();
    this.log.log('Starting reminder scheduler');
    startScheduler();
  }

  async onModuleDestroy(): Promise<void> {
    stopScheduler();
  }
}

@Module({
  providers: [SchedulerService],
  exports: [SchedulerService],
})
export class SchedulerNestModule {}
