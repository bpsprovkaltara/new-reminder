export type DeliveryKind = 'INITIAL' | 'FOLLOWUP';
export type DeliveryStatus = 'QUEUED' | 'SENT' | 'FAILED' | 'SKIPPED' | 'EXPIRED';

export type Delivery = {
  id: string;
  phone: string;
  date: string;
  reminderId: string;
  kind: DeliveryKind;
  followupSeq: number | null;
  slotTime: string;
  status: DeliveryStatus;
  botId: string | null;
  botName: string | null;
  bullJobId: string | null;
  lastError: string | null;
  skipReason: string | null;
  sentAt: string | null;
  createdAt: string;
  updatedAt: string;
};

export type DeliveryFailure = Pick<
  Delivery,
  'id' | 'phone' | 'date' | 'reminderId' | 'status' | 'lastError' | 'skipReason' | 'updatedAt'
>;
