---
name: new-reminder
description: Visual system for the WhatsApp reminder operations dashboard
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

# new-reminder visual system

## Identity and character

The operations dashboard uses the established BPS Provinsi Kalimantan Utara identity. Tables, filters, cards, and feedback help admins read delivery status and take action.

## Visual stack

The React and TanStack Start SPA uses Tailwind v4, lucide-react, and components copied from the BPS design system's shadcn registry. See `apps/web/components.json` and `apps/web/src/components/ui/`. Change registry components upstream and sync them here. The stylesheet `apps/web/src/styles.css` imports `./styles/bps-tokens.css` and the Google fonts Fraunces, IBM Plex Sans, IBM Plex Mono, and Gabarito. The root route sets `lang=id` and includes the Query, Tooltip, and Toaster providers.

## Color tokens

The frontmatter records values resolved from the package's `tokens.css`. Navy marks actions, warm surfaces color backgrounds and cards, and crimson marks destructive actions. Use semantic tokens in components so CSS can select light and dark values at runtime.

The values come from aliases such as `brand-primary`, `surface-canvas`, `content-primary`, and `border-subtle`. Refresh this snapshot from the CSS after package upgrades. The existing Impeccable document workflow can extract the values.

## Typography

Display type is available for headings. Body text uses IBM Plex Sans, and technical data can use the monospace face. Follow the existing component hierarchy and utilities to keep numbers and statuses easy to scan.

## Layout

Data tables have sticky headers, hover and focus-within row states, normal and dense cells, footers, and pagination. `dt-card` uses a label-value grid and `dt-pager` can wrap. The session loading screen uses flex and a viewport minimum height outside the CSS layers so utility builds preserve centering.

## Components

- Reuse variants and focus states from the design system's Button, Input, Badge, and Card primitives.
- Cards use a border, a semantic surface token, and `shadow-sm`. Badges show status labels.
- `apps/web/src/components/data-table.tsx` and the `dt-*` classes share list layout and pagination.
- Route files and query hooks separate navigation, server state, and mutations. Preserve the cookie, CSRF, and API key contracts.
- Reminders are a small catalog with client-side pagination. Users and deliveries use server-side pagination as their datasets grow.

## Public pages

The logo is `NewRemindersWordmark` wherever the name fits, sized by height. `NewRemindersMark` stands alone only where just an icon fits: the collapsed sidebar and the favicon.

The landing page (`/`) and login (`/login`) share one look that the dashboard does not use. Their styles live in `apps/web/src/styles/public.css` under `.public-page`, which remaps a few tokens so the Button and Input primitives follow it.

- Color: amber-500 panels and navy-950 on cream. Text on orange is always navy-950.
- Type: Gabarito 600 for headings, bubbles and the main button; IBM Plex Sans for the rest.
- Illustration (`components/PublicArt.tsx`): flat shapes only, no outlines, shading or realistic detail. The main drawing is a phone; a reminder comes out of it as a bubble with clock hands, and a check replies. The calendar panel repeats the bubble clock in small. Show one main drawing per page and at most three chat bubbles with text.
- Copy: short and generic. Do not promise reminder times or attendance reminders; admins decide those. Never show the bot's WhatsApp number on public pages.

## Motion

`styles.css` shortens animations and transitions for `prefers-reduced-motion`. Row transitions indicate interaction. Keep operational feedback readable.

Follow the BPS motion standard and its tokens (120/200/320ms, DS ease-out). Overlays, sheets, tabs, buttons and toasts get their motion from the registry copies and `tw-animate-css`, which `styles/bps-tokens.css` imports. App-owned motion:

- Route change: `AuthenticatedShell` keys the page wrapper by the committed leaf match and applies `animate-page-in`. Only the content fades and rises; the sidebar and topbar stay still, and search-param changes do not replay it.
- `src/lib/motion.ts` holds the shared classes: `fadeIn` for blocks that appear after a toggle, load or error (conditional form fields, `role="alert"` messages, the dashboard KPI grid, new table rows and cards), `enterFromTop` for the users bulk action bar, `popIn` for copied checkmarks and `detailsFadeIn` for native `<details>`.
- Landing and login (`styles/public.css`) are the one exception to the app timings, matching the Kinara and Menara landing pages: curve `0.2, 0.8, 0.2, 1`, about 0.9s, 0.14s between steps. The nav fades in; the hero copy and the login card rise in turn (the SSO card's title, error line, SSO button and "Akses admin darurat" link, or the local form behind that link), while "Memuat opsi masuk…" only fades in if the SSO status takes longer than 0.4s; the phone drawing settles before its two bubbles pop out. On the landing page the panels, the schedule's days, the reminder and reply bubbles, the crescent and the footer reveal with CSS scroll-driven animations (`animation-timeline: view()`) inside `@supports`, so browsers without them show everything at once. All of it sits under `prefers-reduced-motion: no-preference`.
- Enter only; exits are instant. Animate opacity and transform only. Do not add a JS motion library.

## Accessibility

The UI is in Indonesian. Preserve focus-visible and focus-within states, field labels, semantic tables, and text feedback. Check keyboard interaction, accessible names, and contrast when the UI changes. WCAG certification has yet to be established.

## Anti-references

Use the existing components and tokens. Exclude credentials, pairing codes, and personal data from decorative elements and examples.

## Usage notes

The [product guide](PRODUCT.md) records business context. This document is the visual reference linked from the package README. The local Impeccable sidecar `.impeccable/design.json`, when present, holds extensions and snippets. This document holds the color, type, radius, and spacing primitives.
