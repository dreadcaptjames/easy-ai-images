import { useCallback, useEffect, useRef, useState } from 'react'
import type { ApiName, AppEvents, AsyncApi } from '../../shared/types'

declare global {
  interface Window {
    bridge: {
      call(name: string, args: unknown[]): Promise<{ ok?: unknown; error?: string }>
      listen(handler: (event: string, value: unknown) => void): void
    }
  }
}

export const api = new Proxy({} as AsyncApi, {
  get: (_target, name: ApiName) => async (...args: unknown[]) => {
    const reply = await window.bridge.call(name, args)
    if (reply.error !== undefined) throw new Error(reply.error)
    return reply.ok
  }
})

type Handler = (value: never) => void
const handlers = new Map<string, Set<Handler>>()
window.bridge.listen((event, value) => handlers.get(event)?.forEach((handler) => handler(value as never)))

export function onEvent<K extends keyof AppEvents>(event: K, handler: (value: AppEvents[K]) => void): () => void {
  const set = handlers.get(event) ?? new Set()
  handlers.set(event, set.add(handler as Handler))
  return () => { set.delete(handler as Handler) }
}

export function useEvent<K extends keyof AppEvents>(event: K, handler: (value: AppEvents[K]) => void): void {
  const latest = useRef(handler)
  latest.current = handler
  useEffect(() => onEvent(event, (value) => latest.current(value)), [event])
}

/** Loads something, and loads it again whenever one of the events fires. */
export function useLoaded<T>(load: () => Promise<T>, events: (keyof AppEvents)[], initial: T): [T, () => void] {
  const [value, setValue] = useState(initial)
  const latest = useRef(load)
  latest.current = load
  const refresh = useCallback(() => { void latest.current().then(setValue, () => {}) }, [])
  useEffect(() => {
    refresh()
    const stops = events.map((event) => onEvent(event, refresh))
    return () => stops.forEach((stop) => stop())
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refresh])
  return [value, refresh]
}

export function bytes(size: number): string {
  if (!size) return ''
  if (size < 1e6) return `${Math.max(1, Math.round(size / 1e3))} KB`
  if (size < 1e9) return `${Math.round(size / 1e6)} MB`
  return `${(size / 1e9).toFixed(1)} GB`
}
export const count = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}K` : String(n))
export function duration(seconds: number): string {
  if (!Number.isFinite(seconds)) return ''
  if (seconds < 60) return 'under a minute left'
  if (seconds < 3600) return `about ${Math.round(seconds / 60)} min left`
  return `about ${(seconds / 3600).toFixed(1)} hours left`
}
