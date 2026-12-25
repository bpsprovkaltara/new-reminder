import { CalendarCheck2, CheckCheck, ListChecks, Repeat2 } from 'lucide-react'
import { NewRemindersMark } from './NewRemindersMark'

/**
 * Panel merek di halaman masuk (landing page) New Reminders.
 * Mengikuti pola Menara, Kinara dan Suaraku: latar navy, aurora halus,
 * judul serif dengan aksen oranye, deret ringkasan, dan hak cipta BPS.
 * Pratinjau obrolan hanya berisi teks contoh, tanpa data pribadi.
 */

const HIGHLIGHTS = [
  {
    icon: CalendarCheck2,
    value: 'Hari kerja',
    label: 'Libur dan cuti dihitung',
  },
  { icon: Repeat2, value: 'Fibonacci', label: 'Jeda tindak lanjut' },
  { icon: ListChecks, value: 'Terlacak', label: 'Status tiap pengiriman' },
] as const

export function LoginBrandPanel() {
  return (
    <aside className="nr-brand" aria-label="Tentang New Reminders">
      <div
        className="nr-brand__aurora nr-brand__aurora--1"
        aria-hidden="true"
      />
      <div
        className="nr-brand__aurora nr-brand__aurora--2"
        aria-hidden="true"
      />
      <div
        className="nr-brand__aurora nr-brand__aurora--3"
        aria-hidden="true"
      />
      <div className="nr-brand__grid" aria-hidden="true" />

      <div className="nr-brand__top nr-enter" style={{ animationDelay: '0ms' }}>
        <div className="flex items-center gap-3">
          <NewRemindersMark className="size-11 text-white" />
          <span className="font-display text-2xl font-semibold tracking-wide text-white">
            New Reminders
          </span>
        </div>
        <p className="mt-1 text-base text-sidebar-muted">
          Pengingat WhatsApp BPS Kalimantan Utara
        </p>
      </div>

      <div className="nr-brand__hero">
        <h1
          className="nr-enter font-display text-4xl font-semibold leading-[1.15] text-white xl:text-[2.75rem]"
          style={{ animationDelay: '80ms' }}
        >
          Setiap pengingat <span className="text-brand-accent">sampai</span>,
          <br />
          setiap balasan tercatat.
        </h1>
        <p
          className="nr-enter mt-4 max-w-md text-lg leading-relaxed text-white/75"
          style={{ animationDelay: '160ms' }}
        >
          Jadwalkan pengingat WhatsApp, kirim tindak lanjut bagi yang belum
          membalas, dan pantau status setiap pengiriman dari satu dasbor.
        </p>

        <ChatPreview />
      </div>

      <div
        className="nr-brand__foot nr-enter"
        style={{ animationDelay: '320ms' }}
      >
        <ul className="nr-brand__stats">
          {HIGHLIGHTS.map(({ icon: Icon, value, label }) => (
            <li key={value} className="nr-brand__stat">
              <span className="flex items-center gap-2 text-lg font-semibold text-white">
                <Icon className="size-4 text-brand-accent" aria-hidden="true" />
                {value}
              </span>
              <span className="mt-0.5 block text-xs text-sidebar-muted">
                {label}
              </span>
            </li>
          ))}
        </ul>
        <p className="mt-8 text-xs text-sidebar-muted">
          &copy; {new Date().getFullYear()} Badan Pusat Statistik Provinsi
          Kalimantan Utara.
        </p>
      </div>
    </aside>
  )
}

/** Contoh percakapan: pengingat masuk, dibalas, lalu tercatat terkonfirmasi. */
function ChatPreview() {
  return (
    <div
      className="nr-chat nr-enter"
      style={{ animationDelay: '240ms' }}
      aria-hidden="true"
    >
      <div className="nr-chat__bubble nr-chat__bubble--in">
        <span className="nr-chat__unread" />
        <p className="text-sm font-semibold text-white">
          Pengingat presensi pagi
        </p>
        <p className="mt-0.5 text-sm text-white/80">
          Jangan lupa presensi sebelum pukul 07.30. Balas pesan ini bila sudah.
        </p>
        <span className="nr-chat__time">07.15</span>
      </div>
      <div className="nr-chat__bubble nr-chat__bubble--out">
        <p className="text-sm text-white">Sudah 👍</p>
        <span className="nr-chat__time">
          07.22
          <CheckCheck className="size-3.5 text-sky-300" />
        </span>
      </div>
      <div className="nr-chat__status">
        <span className="nr-chat__dot" />
        Terkonfirmasi pukul 07.22
      </div>
    </div>
  )
}
