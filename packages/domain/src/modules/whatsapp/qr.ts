import QRCode from 'qrcode';
import { wa } from './index';
import { getBotQrRuntime } from './registry';

export type WaQrPayload = {
  connected: boolean;
  qr: string | null;
  dataUrl: string | null;
  generatedAt: string | null;
  pairing: { enabled: boolean; phone: string | null; code: string | null; generatedAt: string | null };
};

async function encodeQrDataUrl(qr: string | null): Promise<string | null> {
  if (!qr) return null;
  try {
    return await QRCode.toDataURL(qr);
  } catch {
    return null;
  }
}

/** Dashboard QR/pairing view of this process's WhatsApp session (worker or `all` role only). */
export async function buildWaQrPayload(): Promise<WaQrPayload> {
  const { qr, generatedAt } = wa.getQr();
  const dataUrl = await encodeQrDataUrl(qr);
  return { connected: wa.getIsReady(), qr, dataUrl, generatedAt, pairing: wa.getPairingStatus() };
}

/** Dashboard QR/pairing view for one specific bot session only. */
export async function buildBotQrPayload(
  botId: string,
  sessionId?: string,
): Promise<WaQrPayload & { botId: string }> {
  const runtime = getBotQrRuntime(botId, sessionId);
  const dataUrl = await encodeQrDataUrl(runtime.qr);
  return {
    botId,
    connected: runtime.connected,
    qr: runtime.qr,
    dataUrl,
    generatedAt: runtime.generatedAt,
    pairing: runtime.pairing,
  };
}
