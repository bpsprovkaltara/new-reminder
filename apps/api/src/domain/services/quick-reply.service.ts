/** Maps WhatsApp quick-reply digits to internal action keys (business semantics unchanged). */
export type QuickReplyAction = 'done' | 'snooze' | 'leave' | 'travel';

export function parseQuickReplyBody(body: string): QuickReplyAction | null {
  const t = body.trim();
  if (t === '1') return 'done';
  if (t === '2') return 'snooze';
  if (t === '3') return 'leave';
  if (t === '4') return 'travel';
  return null;
}
