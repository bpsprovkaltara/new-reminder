export type IncomingMessage = {
  id: string;
  botId?: string;
  from: string;
  body: string;
  type: string;
  selectedButtonId: string | null;
  selectedRowId: string | null;
  quotedMessageId?: string | null;
  raw: unknown;
  getContact: () => Promise<{ number: string; id: { user: string } }>;
  reply: (text: string) => Promise<unknown>;
};
