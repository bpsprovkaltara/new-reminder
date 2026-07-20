import { Global, Module, OnModuleDestroy, Injectable } from '@nestjs/common';
import { getPrisma, disconnectPrisma } from '../domain/infra/prisma';
import * as db from '../domain/db/database';

@Injectable()
export class PrismaService implements OnModuleDestroy {
  client = getPrisma();

  async connect(): Promise<void> {
    await db.connect();
  }

  async onModuleDestroy(): Promise<void> {
    await disconnectPrisma();
  }
}

@Global()
@Module({
  providers: [PrismaService],
  exports: [PrismaService],
})
export class PrismaModule {}
