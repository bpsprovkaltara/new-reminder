import { QueryClientProvider } from '@tanstack/react-query'
import { render, renderHook } from '@testing-library/react'
import type { RenderOptions } from '@testing-library/react'
import type { ReactElement, ReactNode } from 'react'
import { makeQueryClient } from '../lib/query-client'

export function renderWithQueryClient(
  ui: ReactElement,
  options?: RenderOptions,
) {
  const Wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={makeQueryClient()}>
      {children}
    </QueryClientProvider>
  )
  return render(ui, { wrapper: Wrapper, ...options })
}

export function renderHookWithQueryClient<TResult>(hook: () => TResult) {
  const client = makeQueryClient()
  const Wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  )
  return { client, ...renderHook(hook, { wrapper: Wrapper }) }
}
