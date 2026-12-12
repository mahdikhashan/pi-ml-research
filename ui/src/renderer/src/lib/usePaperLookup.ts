// Papers a reply mentions only by id: ask the backend for their titles, so they become buttons even when the
// tool results that listed them were not recorded (older replies) or were cut.
import { useEffect, useState } from 'react'
import { api, enc } from './api'
import type { PaperRef } from './paperMentions'

const cache = new Map<string, PaperRef | null>()

export function usePaperLookup(ids: string[]): PaperRef[] {
  const [, setLoaded] = useState(0)
  const missing = ids.filter((id) => !cache.has(id))
  const key = missing.join(',')
  useEffect(() => {
    if (!key) return
    api.get<{ papers: Record<string, PaperRef> }>(`/api/papers/lookup?ids=${enc(key)}`).then((r) => {
      for (const id of key.split(',')) cache.set(id, r.papers[id] ?? null)
      setLoaded((n) => n + 1)
    }, () => undefined)
  }, [key])
  const found = ids.map((id) => cache.get(id)).filter((p): p is PaperRef => !!p)
  return useStable(found)
}

/** The same array while its ids do not change, so the caller's memos hold. */
function useStable(refs: PaperRef[]): PaperRef[] {
  const [held, setHeld] = useState(refs)
  const changed = refs.map((r) => r.id).join() !== held.map((r) => r.id).join()
  if (changed) setHeld(refs)
  return changed ? refs : held
}
