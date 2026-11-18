# Login admin

## Sub-features
Admin fiktif masuk ke dashboard; pengunjung tanpa sesi diarahkan ke login.

## How to get to it (user POV)
Buka `/login` dan isi email serta sandi akun uji di `docs/testing.md`.

## Driving it with Playwright
`scripts/verify-new-reminder.sh` menjalankan `e2e/auth.setup.ts` melalui role web dan menunggu URL `/` sebelum drive pengguna.

## Gotchas
Jangan memakai akun produksi. Penolakan sandi salah ada di `e2e/role-matrix.spec.ts` dan tidak dibuktikan oleh helper utama.
