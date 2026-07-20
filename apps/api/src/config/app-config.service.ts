import { Injectable } from '@nestjs/common';
import { env } from '../domain/config/env';

export const loadEnvConfig = () => ({ ...env });

@Injectable()
export class AppConfigService {
  get raw() {
    return env;
  }

  get role() {
    return env.REMINDER_ROLE;
  }

  get port() {
    return env.PORT;
  }
}
