export type WhatsappBotAdminState = 'pending_pairing' | 'active' | 'disabled';

export type WhatsappBotConnectionState =
  | 'connecting'
  | 'qr'
  | 'pairing'
  | 'ready'
  | 'logged_out'
  | 'exhausted'
  | 'disabled'
  | 'unreachable';

export type WhatsappBotSummary = {
  id: string;
  name: string;
  phone: string | null;
  enabled: boolean;
  adminState: WhatsappBotAdminState;
  isPrimary: boolean;
  connectionState: WhatsappBotConnectionState;
  isReady: boolean;
  pairedAt: string | null;
  createdAt: string;
  updatedAt: string;
};

export type WhatsappBotListResponse = {
  primaryBotId: string | null;
  bots: WhatsappBotSummary[];
};
