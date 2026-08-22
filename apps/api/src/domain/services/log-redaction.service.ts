/**
 * Build a PII-redacted payload for logging inbound WhatsApp messages.
 * The repo contract forbids logging WhatsApp message bodies or unnecessary
 * personal data — log only shape metadata plus a masked phone.
 */
export type RedactedInboundMessageLog = {
  correlationId: string;
  fromKind: 'lid' | 'jid';
  phoneMasked: string;
  bodyLength: number;
  interactive: boolean;
};

function maskPhone(phone: string): string {
  return phone.length > 7 ? `${phone.slice(0, 4)}****${phone.slice(-3)}` : '****';
}

export function redactInboundMessageLog(
  correlationId: string,
  from: string,
  resolvedPhone: string,
  phone: string,
  body: string,
  interactive: boolean,
): RedactedInboundMessageLog {
  return {
    correlationId,
    fromKind: from.endsWith('@lid') ? 'lid' : 'jid',
    phoneMasked: maskPhone(resolvedPhone || phone),
    bodyLength: body.length,
    interactive,
  };
}
