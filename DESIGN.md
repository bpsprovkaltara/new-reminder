---
name: new-reminder
description: Sistem visual dashboard operasi reminder WhatsApp
colors:
  primary: "hsl(214 52% 20%)"
  primary-foreground: "hsl(210 40% 98%)"
  background: "hsl(33 20% 97%)"
  foreground: "hsl(215 60% 13%)"
  card: "hsl(34 29% 94%)"
  muted: "hsl(34 29% 94%)"
  muted-foreground: "hsl(215 19% 35%)"
  border: "hsl(36 30% 89%)"
  destructive: "hsl(0 72% 51%)"
  dark-primary: "hsl(210 30% 76%)"
  dark-background: "hsl(218 70% 8%)"
  dark-card: "hsl(215 60% 13%)"
typography:
  display:
    fontFamily: "Fraunces, Georgia, Times New Roman, serif"
  body:
    fontFamily: "IBM Plex Sans, system-ui, -apple-system, sans-serif"
  mono:
    fontFamily: "IBM Plex Mono, JetBrains Mono, Cascadia Code, monospace"
rounded:
  sm: "0.25rem"
  md: "0.375rem"
  lg: "0.5rem"
  xl: "0.625rem"
spacing:
  dense-row-y: "0.5rem"
  row-y: "0.75rem"
  cell-x: "1rem"
components:
  card:
    backgroundColor: "{colors.card}"
    textColor: "{colors.foreground}"
    padding: "1.5rem"
  badge-primary:
    backgroundColor: "{colors.primary}"
    textColor: "{colors.primary-foreground}"
    padding: "0.125rem 0.5rem"
---

# Sistem visual new-reminder

## Identitas dan karakter

Dashboard operasi memakai identitas BPS Provinsi Kalimantan Utara yang sudah diimpor. Antarmuka membantu admin membaca pengiriman/status dan menjalankan tindakan, dengan tabel, filter, kartu dan feedback. Arah visual existing dipertahankan; metafora atau positioning baru tidak ditetapkan dalam dokumentasi ini.

## Stack visual

React/TanStack Start SPA, Tailwind v4, lucide-react dan salinan shadcn registry design system BPS (`apps/web/components.json`, item di `apps/web/src/components/ui/` dan sejenisnya; jangan diedit lokal). `apps/web/src/styles.css` mengimpor `./styles/bps-tokens.css` dan font Google Fraunces/IBM Plex Sans/Mono; root route menerapkan lang=id serta providers Query/Tooltip/Toaster.

## Token warna

Frontmatter mencatat semantic token yang di-resolve dari paket tokens.css: navy untuk aksi, warm surface untuk background/card, dan crimson untuk destructive. CSS runtime tetap memilih token terang/dark; jangan hardcode warna terang dalam komponen.

Nilai berasal dari alias semantic paket, termasuk brand-primary/surface-canvas/content-primary/border-subtle. Saat paket di-upgrade, ekstrak ulang melalui impeccable document; jangan mengubah CSS supaya cocok dengan snapshot dokumen.

## Tipografi

Font display tersedia untuk peran heading paket; body memakai IBM Plex Sans, data teknis dapat memakai mono. Import font tidak berarti semua peran dipakai pada setiap halaman. Gunakan hierarchy/utility komponen yang ada; angka/status harus mudah dipindai.

## Layout

Data table mempunyai header sticky, row hover/focus-within, cell normal/dense, footer dan pager. `dt-card` memakai grid label/nilai untuk presentasi kartu; `dt-pager` dapat wrap. Login screen menggunakan flex dan min-height viewport di luar layer agar utility build tidak menghilangkan centering.

## Komponen

- Primitif Button/Input/Badge/Card berasal dari paket design system; variant dan focus state tidak diimplementasikan ulang.
- Card memakai border, semantic surface dan shadow-sm; badge menampilkan label status.
- `apps/web/src/components/data-table.tsx` dan kelas dt-* menyatukan struktur daftar/pagination.
- Route file dan query hooks memisahkan navigasi, server state dan mutasi; UI tidak mengganti mekanisme cookie/CSRF/API key.
- Reminder/tim merupakan katalog kecil dengan client paging; pengguna/delivery memakai paging server karena data tumbuh.

## Motion

styles.css menurunkan animation/transition duration saat prefers-reduced-motion. Transisi row menandai interaksi; jangan mengubah feedback operasional menjadi animasi dekoratif yang menghalangi pembacaan.

## Aksesibilitas

Root document berbahasa Indonesia. Pertahankan focus-visible/focus-within, label field, semantic table dan feedback teks. Audit keyboard/nama aksesibel/kontras diperlukan ketika UI berubah; belum ada klaim sertifikasi WCAG.

## Anti-referensi

Anti-referensi visual tambahan: diisi operator — belum ditetapkan. Guardrail yang sudah terbukti adalah memakai komponen/token incumbent dan menjaga privasi: jangan menampilkan token, pairing credentials atau PII sebagai elemen dekoratif/contoh.

## Catatan pemakaian

PRODUCT memegang konteks bisnis. DESIGN adalah satu dokumen normatif visual di root; README paket menautkannya. Sidecar lokal .impeccable/design.json menyimpan extensions dan snippets, bukan salinan color/type/radius/spacing primitives.
