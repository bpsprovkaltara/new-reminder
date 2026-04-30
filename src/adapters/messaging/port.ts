import type { WAMessage } from '@whiskeysockets/baileys';

export type SendTextOptions = {
  quoted?: WAMessage;
};

export interface MessagingPort {
  sendText(phone: string, text: string, options?: SendTextOptions): Promise<unknown | null>;
  getIsReady(): boolean;
}
