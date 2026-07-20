import { Global, Module, OnModuleDestroy, Injectable } from '@nestjs/common';
import { closeRedis, getRedisConnection } from '../domain/infra/redis';

@Injectable()
export class RedisService implements OnModuleDestroy {
  get client() {
    return getRedisConnection();
  }

  async onModuleDestroy(): Promise<void> {
    await closeRedis();
  }
}

@Global()
@Module({
  providers: [RedisService],
  exports: [RedisService],
})
export class RedisModule {}
