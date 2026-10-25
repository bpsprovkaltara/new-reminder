// Suite node:test berjalan di Node (bun test tidak mendukung node:test bersarang), sedangkan kode
// aplikasi memakai Bun.password. Shim ini menyediakan API yang sama lewat npm `argon2` (devDependency).
// Kontrak Bun.password sebenarnya diuji oleh `bun test test/bun`.
import argon2 from 'argon2';

if (typeof (globalThis as { Bun?: unknown }).Bun === 'undefined') {
  (globalThis as unknown as { Bun: unknown }).Bun = {
    password: {
      hash: (pw: string) => argon2.hash(pw, { type: argon2.argon2id }),
      verify: (pw: string, hash: string) => argon2.verify(hash, pw),
    },
  };
}
