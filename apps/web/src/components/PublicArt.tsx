import type { CSSProperties } from 'react'

/** Drawings for the landing and login pages. Colors come from styles/public.css. */

const BUBBLE =
  'M0 -236A236 236 0 0 1 0 236H-206Q-236 236 -236 206V0A236 236 0 0 1 0 -236Z'

/** A chat bubble that is also a clock face. */
function BubbleClock({ body, hands }: { body: string; hands: string }) {
  return (
    <>
      <path className={body} d={BUBBLE} />
      <path className={hands} d="M0 -132V0L80 46" strokeWidth="30" />
    </>
  )
}

/** The main drawing: a reminder comes out of the phone and gets a check in reply. */
export function ReminderPhone({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 460 480" aria-hidden="true">
      <circle className="art-amber" cx="208" cy="248" r="208" />
      <g transform="rotate(-9 200 246)">
        <rect
          className="art-ink"
          x="88"
          y="18"
          width="232"
          height="448"
          rx="44"
        />
        <rect
          className="art-cream"
          x="104"
          y="34"
          width="200"
          height="416"
          rx="30"
        />
        <rect
          className="art-ink"
          x="168"
          y="48"
          width="72"
          height="16"
          rx="8"
        />
        <rect
          className="art-sand"
          x="124"
          y="96"
          width="112"
          height="40"
          rx="16"
        />
        <rect
          className="art-sand"
          x="124"
          y="148"
          width="72"
          height="40"
          rx="16"
        />
      </g>
      <g className="art-pop">
        <g transform="translate(324 204) scale(.56)">
          <BubbleClock body="art-reminder" hands="art-reminder-hands" />
        </g>
      </g>
      <g className="art-pop art-pop--reply">
        <path
          className="art-reply"
          d="M146 322H224Q258 322 258 356V406Q258 414 250 414H146Q112 414 112 380V356Q112 322 146 322Z"
          strokeWidth="18"
        />
        <path
          className="art-reply-check"
          d="M147 371L165 389L202 347M181 385L185 389L221 347"
          strokeWidth="8.5"
        />
      </g>
    </svg>
  )
}

const REMINDER_DAYS = new Set([1, 4, 9, 12, 15, 20, 24])
const CLOCK_DAY = 12

/** Four weeks of dots; a day with a reminder is a chat bubble. */
export function DotCalendar() {
  return (
    <svg viewBox="0 0 608 336" aria-hidden="true">
      {Array.from({ length: 28 }, (_, day) => {
        const x = (day % 7) * 90 + 34
        const y = Math.floor(day / 7) * 89 + 34
        // `--public-day` staggers the fade-in in public.css as the panel scrolls into view.
        const order = { '--public-day': day } as CSSProperties
        if (!REMINDER_DAYS.has(day)) {
          return (
            <circle
              key={day}
              className="art-ink"
              cx={x}
              cy={y}
              r="6"
              style={order}
            />
          )
        }
        return (
          <g
            key={day}
            transform={`translate(${x} ${y}) scale(.144)`}
            style={order}
          >
            {day === CLOCK_DAY ? (
              <BubbleClock body="art-paper" hands="art-ink-line" />
            ) : (
              <path className="art-ink" d={BUBBLE} />
            )}
          </g>
        )
      })}
    </svg>
  )
}

export function Crescent() {
  return (
    <svg viewBox="0 0 100 100" aria-hidden="true">
      <path
        className="art-orange"
        d="M62 4A48 48 0 1 0 96 62A40 40 0 0 1 62 4Z"
      />
    </svg>
  )
}
