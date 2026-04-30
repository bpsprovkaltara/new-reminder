import type { MessagingPort, SendTextOptions } from './port';
import { wa } from '../../modules/whatsapp';

export const baileysMessaging: MessagingPort = {
  sendText(phone: string, text: string, options?: SendTextOptions) {
    return wa.sendMessage(phone, text, options ?? {});
  },
  getIsReady() {
    return wa.getIsReady();
  },
};
