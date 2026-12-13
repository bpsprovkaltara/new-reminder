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

The React and TanStack Start SPA uses Tailwind v4, lucide-react, and components copied from the BPS design system's shadcn registry. See `apps/web/components.json` and `apps/web/src/components/ui/`. Change registry components upstream and sync them here. The stylesheet `apps/web/src/styles.css` imports `./styles/bps-tokens.css` and the Google fonts Fraunces, IBM Plex Sans, and IBM Plex Mono. The root route sets `lang=id` and includes the Query, Tooltip, and Toaster providers.

## Color tokens

The frontmatter records values resolved from the package's `tokens.css`. Navy marks actions, warm surfaces color backgrounds and cards, and crimson marks destructive actions. Use semantic tokens in components so CSS can select light and dark values at runtime.

The values come from aliases such as `brand-primary`, `surface-canvas`, `content-primary`, and `border-subtle`. Refresh this snapshot from the CSS after package upgrades. The existing Impeccable document workflow can extract the values.

## Typography

Display type is available for headings. Body text uses IBM Plex Sans, and technical data can use the monospace face. Follow the existing component hierarchy and utilities to keep numbers and statuses easy to scan.

## Layout

Data tables have sticky headers, hover and focus-within row states, normal and dense cells, footers, and pagination. `dt-card` uses a label-value grid and `dt-pager` can wrap. The login screen uses flex and a viewport minimum height outside the CSS layers so utility builds preserve centering.

## Components

- Reuse variants and focus states from the design system's Button, Input, Badge, and Card primitives.
- Cards use a border, a semantic surface token, and `shadow-sm`. Badges show status labels.
- `apps/web/src/components/data-table.tsx` and the `dt-*` classes share list layout and pagination.
- Route files and query hooks separate navigation, server state, and mutations. Preserve the cookie, CSRF, and API key contracts.
- Reminders and teams are small catalogs with client-side pagination. Users and deliveries use server-side pagination as their datasets grow.

## Motion

`styles.css` shortens animations and transitions for `prefers-reduced-motion`. Row transitions indicate interaction. Keep operational feedback readable.

## Accessibility

The UI is in Indonesian. Preserve focus-visible and focus-within states, field labels, semantic tables, and text feedback. Check keyboard interaction, accessible names, and contrast when the UI changes. WCAG certification has yet to be established.

## Anti-references

Use the existing components and tokens. Exclude credentials, pairing codes, and personal data from decorative elements and examples.

## Usage notes

The [product guide](PRODUCT.md) records business context. This document is the visual reference linked from the package README. The local Impeccable sidecar `.impeccable/design.json`, when present, holds extensions and snippets. This document holds the color, type, radius, and spacing primitives.
