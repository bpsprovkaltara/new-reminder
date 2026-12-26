/**
 * Isi pembuka halaman masuk New Reminders: judul, satu kalimat, dan tiga
 * hal yang dikerjakan aplikasi. Ditata seperti lembar cetak di atas kertas
 * hangat, tanpa panel gelap, aurora, atau tiruan antarmuka.
 */

const FACTS = [
  { term: 'Hari kerja', detail: 'Libur nasional dan cuti pegawai dilewati.' },
  {
    term: 'Tindak lanjut',
    detail:
      'Yang belum membalas diingatkan lagi, dengan jeda yang makin panjang.',
  },
  {
    term: 'Tercatat',
    detail: 'Setiap pengiriman punya status sampai selesai.',
  },
] as const

export function LoginIntro() {
  return (
    <section className="nr-login__intro" aria-labelledby="nr-login-title">
      <h1 id="nr-login-title" className="nr-login__title">
        <span className="nr-login__line">Pengingat yang sampai,</span>{' '}
        <span className="nr-login__line">balasan yang tercatat.</span>
      </h1>
      <p className="nr-login__lede">
        Pengingat WhatsApp terjadwal untuk pegawai BPS Provinsi Kalimantan
        Utara.
      </p>
    </section>
  )
}

export function LoginFacts() {
  return (
    <ul className="nr-login__facts" aria-label="Yang dikerjakan New Reminders">
      {FACTS.map(({ term, detail }) => (
        <li key={term} className="nr-login__fact">
          <span className="nr-login__term">{term}</span>
          <span className="nr-login__detail">{detail}</span>
        </li>
      ))}
    </ul>
  )
}
