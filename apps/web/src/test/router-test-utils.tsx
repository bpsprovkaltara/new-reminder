import { QueryClientProvider } from '@tanstack/react-query'
import {
  RouterProvider,
  createMemoryHistory,
  createRouter,
} from '@tanstack/react-router'
import type { QueryClient } from '@tanstack/react-query'
import { render } from '@testing-library/react'
import { routeTree } from '../routeTree.gen'
import { makeQueryClient } from '../lib/query-client'

export function renderWithRouter({
  initialEntries = ['/'],
  queryClient = makeQueryClient(),
}: {
  initialEntries?: string[]
  queryClient?: QueryClient
} = {}) {
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries }),
    context: { queryClient },
  })

  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
    // The root route renders <html><body>; mounting it in a div inside <body> makes React
    // adopt <body> as a singleton whose root container is its own child, so the event
    // system loops forever on the first portal/body-level event.
    { container: document, baseElement: document.body },
  )

  return { router, ...view }
}