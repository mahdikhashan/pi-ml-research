// Pages moved to their own window are drawn there by this same app (one store, one chat), so anything that looks
// into "the document" must look into theirs too.
import type { PageId } from './store'

export const popouts = new Map<PageId, Window>()

const windows = (): Window[] => [window, ...popouts.values()].filter((w) => !w.closed)

export const byId = (id: string): HTMLElement | null => windows().map((w) => w.document.getElementById(id)).find(Boolean) ?? null

/** Copy from whichever window the click was in: the clipboard only listens to the focused one. */
export const copyText = (text: string): Promise<void> => (windows().find((w) => w.document.hasFocus()) ?? window).navigator.clipboard.writeText(text)

export const frameName = (page: PageId) => `pmr-page:${page}`

export function focusPopout(page: PageId) {
  if (window.pmr?.popout) void window.pmr.popout.focus(frameName(page))
  else popouts.get(page)?.focus()
}
