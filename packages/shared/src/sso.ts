export const SSO_CHANNEL_NAME = 'bps-sso-auth';
export const SSO_STORAGE_KEY = 'bps-sso-result';

export type SsoErrorCode = 'no_access' | 'sso_denied' | 'sso_unavailable';

export const SSO_ERROR_MESSAGES: Record<SsoErrorCode, string> = {
  no_access:
    'Akun Anda tidak terdaftar sebagai pengelola New Reminders. Hubungi administrator sistem.',
  sso_denied:
    'Proses masuk melalui SSO dibatalkan atau kedaluwarsa. Silakan coba lagi.',
  sso_unavailable:
    'Layanan SSO sedang tidak dapat dihubungi. Coba lagi sebentar lagi, atau gunakan akses admin darurat.',
};

export function parseSsoError(value: unknown): SsoErrorCode | null {
  if (
    value === 'no_access' ||
    value === 'sso_denied' ||
    value === 'sso_unavailable'
  ) {
    return value;
  }
  return null;
}

export function sanitizeRequestId(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  return /^[a-zA-Z0-9_-]{8,128}$/.test(value) ? value : null;
}

export function internalPath(value: string | null | undefined): string {
  const base = 'https://app.invalid';
  if (
    value?.startsWith('/') &&
    value.length <= 1024 &&
    !/^\/[/\\]/.test(value)
  ) {
    try {
      const url = new URL(value, base);
      if (
        url.origin === base &&
        !/^\/(\/|login|auth\/sso|api\/)/i.test(url.pathname)
      ) {
        return url.pathname + url.search + url.hash;
      }
    } catch {
      // fall through to default
    }
  }
  return '/dashboard';
}
