import { Module } from '@nestjs/common';
import { BullModule } from '@nestjs/bullmq';

/** BullMQ Nest registration; processors still run via domain start*Worker() for payload parity. */
@Module({
  imports: [
    BullModule.registerQueue({ name: 'reminder-outbound' }),
    BullModule.registerQueue({ name: 'notification-outbound' }),
    BullModule.registerQueue({ name: 'notification-webhook' }),
  ],
  exports: [BullModule],
})
export class QueuesModule {}
