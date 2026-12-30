import { Link, createFileRoute, redirect } from '@tanstack/react-router'
import { getCookie } from '../api'
import { Crescent, DotCalendar, ReminderPhone } from '../components/PublicArt'
import { PublicBrand } from '../components/PublicBrand'
import { SessionPending } from '../components/SessionPending'
import { meQuery } from '../queries/auth'

export const Route = createFileRoute('/')({
  head: () => ({
    meta: [
      { title: 'New Reminders' },
      {
        name: 'description',
        content: 'Pengingat untuk urusan kerja Anda, langsung di WhatsApp.',
      },
    ],
  }),
  beforeLoad: async ({ context }) => {
    // This cookie lives as long as the session. Without it a visitor gets the page
    // at once, with no request that can only answer 401.
    if (!getCookie('web_csrf')) return
    if (await context.queryClient.fetchQuery(meQuery)) {
      throw redirect({ to: '/dashboard', replace: true })
    }
  },
  pendingComponent: SessionPending,
  component: LandingPage,
})

/** The links to /login reload the document: only the server can start the silent SSO check. */
function LandingPage() {
  return (
    <div className="public-page">
      <header className="public-nav public-wrap">
        <PublicBrand />
        <Link to="/login" reloadDocument className="public-link">
          Masuk
        </Link>
      </header>
      <main>
        <section className="public-hero">
          <div className="public-wrap">
            <div className="public-hero__copy">
              <h1>Biar tidak terlewat</h1>
              <p>Pengingat untuk urusan kerja Anda, langsung di WhatsApp.</p>
              <Link to="/login" reloadDocument className="public-cta">
                Masuk
              </Link>
            </div>
          </div>
          <ReminderPhone className="public-art" />
        </section>
        <section className="public-panels public-wrap" aria-label="Cara kerja">
          <div className="public-panel public-panel--schedule">
            <h2>Atur sekali, jalan sendiri</h2>
            <DotCalendar />
          </div>
          <div className="public-panel public-panel--reply">
            <h2>Selesai dengan satu balasan</h2>
            <p className="public-bubble public-bubble--bot">Sudah beres?</p>
            <p className="public-bubble public-bubble--reply">siap</p>
          </div>
          <div className="public-panel public-panel--rest">
            <h2>Tenang saat Anda libur</h2>
            <Crescent />
          </div>
        </section>
      </main>
      <footer className="public-footer public-wrap">
        <span>BPS Provinsi Kalimantan Utara</span>
        <Link to="/login" reloadDocument className="public-link">
          Masuk admin
        </Link>
      </footer>
    </div>
  )
}
