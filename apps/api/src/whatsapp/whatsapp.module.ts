import { Injectable, Logger, Module, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.module';
import { wa } from '../domain/modules/whatsapp';
import {
  clearPendingStates,
  handleMessage,
  setPendingReminder,
} from '../domain/interfaces/whatsapp/message.controller';
import { onReminderSent } from '../domain/modules/reminder-events';
import { metrics } from '../domain/metrics';
import { startReminderWorker, closeReminderQueue } from '../domain/queues/reminder-queue';
import {
  startNotificationWorker,
  startNotificationWebhookWorker,
  closeNotificationQueue,
} from '../domain/queues/notification-queue';
import { env } from '../domain/config/env';

@Injectable()
export class WhatsAppService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger(WhatsAppService.name);

  constructor(private readonly prisma: PrismaService) {}

  async onModuleInit(): Promise<void> {
    await this.prisma.connect();
    this.log.log('Starting WhatsApp client (Baileys)');
    onReminderSent((phone, reminderId) => {
      void setPendingReminder(phone, reminderId);
    });
    wa.onMessage(async (msg) => {
      try {
        await handleMessage(msg);
      } catch (error) {
        metrics.handlerErrors.inc();
        this.log.error('Handler error', error instanceof Error ? error.stack : String(error));
      }
    });
    wa.onReady(async () => {
      startReminderWorker();
      startNotificationWorker();
      startNotificationWebhookWorker();
      if (!env.NOTIFY_WEBHOOK_SECRET.trim()) {
        this.log.error(
          'NOTIFY_WEBHOOK_SECRET is empty — status callbacks DISABLED; callers will never receive SENT/FAILED updates',
        );
      }
    });
    wa.createClient();
  }

  async onModuleDestroy(): Promise<void> {
    await closeReminderQueue();
    await closeNotificationQueue();
    await clearPendingStates();
    await wa.shutdown();
  }
}

@Module({
  providers: [WhatsAppService],
  exports: [WhatsAppService],
})
export class WhatsAppModule {}
