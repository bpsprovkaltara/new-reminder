import QRCode from 'qrcode';
import { wa } from './index';

export type WaQrPayload = {
  connected: boolean;
  qr: string | null;
  dataUrl: string | null;
  generatedAt: string | null;
  pairing: { enabled: boolean; phone: string | null; code: string | null; generatedAt: string | null };
};

/** Dashboard QR/pairing view of this process's WhatsApp session (worker or `all` role only). */
export async function buildWaQrPayload(): Promise<WaQrPayload> {
  const { qr, generatedAt } = wa.getQr();
  let dataUrl: string | null = null;
  if (qr) {
    try {
      dataUrl = await QRCode.toDataURL(qr);
    } catch {
      dataUrl = null;
    }
  }
  return { connected: wa.getIsReady(), qr, dataUrl, generatedAt, pairing: wa.getPairingStatus() };
}
