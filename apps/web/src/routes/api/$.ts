import { createFileRoute } from '@tanstack/react-router'
import { notFound } from '#/server/access'

/** An unknown API path is JSON 404, never the dashboard. */
export const Route = createFileRoute('/api/$')({
  server: {
    handlers: ({ createHandlers }) => createHandlers({ ANY: notFound }),
  },
})
