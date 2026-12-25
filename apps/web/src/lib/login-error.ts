import { ApiError } from '../api'

/** Pesan login yang ramah pengguna; galat lain tetap ditampilkan apa adanya. */
export function loginErrorMessage(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.status === 401)
      return 'Email atau password salah. Silakan coba lagi.'
    if (err.status === 429)
      return 'Terlalu banyak percobaan masuk. Coba lagi sebentar lagi.'
  }
  return err instanceof Error ? err.message : String(err)
}
