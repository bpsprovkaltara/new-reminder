/**
 * App-owned motion classes (BPS motion standard T5–T7). Values follow the DS
 * tokens: 200ms base duration and the DS ease-out (`ease-out` resolves to
 * `--motion-ease-out`). Enter only: exits stay instant. The DS global
 * `prefers-reduced-motion` rule shortens these to near zero.
 *
 * The `animate-in`/`fade-in-0`/`slide-in-*`/`zoom-in-*` utilities come from
 * tw-animate-css, imported by `styles/bps-tokens.css`.
 */

/** Fade for blocks that mount after a toggle, a load or an error. */
export const fadeIn = 'animate-in fade-in-0 duration-200 ease-out'

/** Fade plus a 4px drop for bars that appear above the content they push. */
export const enterFromTop =
  'animate-in fade-in-0 slide-in-from-top-1 duration-200 ease-out'

/** Short pop for a confirmation icon (copied, saved). */
export const popIn = 'animate-in fade-in-0 zoom-in-75 duration-150 ease-out'

/** Fade the body of a native `<details>` each time it opens. */
export const detailsFadeIn =
  '[&[open]>:not(summary)]:animate-in [&[open]>:not(summary)]:fade-in-0 [&[open]>:not(summary)]:duration-200 [&[open]>:not(summary)]:ease-out'
