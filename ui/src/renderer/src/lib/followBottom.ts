// A chat stays at its newest text while a reply streams, until the reader scrolls up; scrolling back to the
// end (or sending a message) follows again.
import { useEffect, useRef, type UIEvent, type WheelEvent } from 'react'

const NEAR = 40 // px from the end that still counts as "at the end" when scrolling down

export function useFollowBottom(chat: string | null | undefined, sent: number, changes: unknown[]) {
  const ref = useRef<HTMLDivElement>(null)
  const follow = useRef(true)
  const top = useRef(0)
  const height = useRef({ now: 0, before: 0 })
  useEffect(() => { follow.current = true }, [chat, sent])
  useEffect(() => {
    const el = ref.current
    if (!el) return
    if (el.scrollHeight !== height.current.now) height.current = { before: height.current.now, now: el.scrollHeight }
    if (follow.current) el.scrollTo({ top: el.scrollHeight })
  }, [...changes, chat, sent])
  const onScroll = (e: UIEvent<HTMLElement>) => {
    const el = e.currentTarget
    const below = el.scrollHeight - el.scrollTop - el.clientHeight
    if (below < 2) follow.current = true
    else if (el.scrollTop < top.current) follow.current = false // any step up, however small
    // while text arrives, the end moves on before the scroll is reported: reaching where it just was counts
    else if (below < NEAR || el.scrollTop + el.clientHeight >= height.current.before - NEAR) follow.current = true
    top.current = el.scrollTop
  }
  // the wheel comes before the scroll event: without this, the next words could pull the view back first
  const onWheel = (e: WheelEvent<HTMLElement>) => { if (e.deltaY < 0 && e.currentTarget.scrollTop > 0) follow.current = false }
  return { ref, onScroll, onWheel }
}
