// A page of the side panel in a window of its own. It is rendered into that window through a portal, so it shares
// the app's state: the chat still sees what is open there, and links in the chat still move it.
import { ActionIcon, MantineThemeProvider, Tooltip } from '@mantine/core'
import { notifications } from '@mantine/notifications'
import { useEffect, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { frameName, popouts } from '../lib/popout'
import { useStore, type PageId } from '../lib/store'
import { Icon, type IconName } from './Icon'

/** Give the new document the app's styles and colour scheme, and keep them in step. */
function mirror(doc: Document): () => void {
  const styles = () => {
    doc.head.querySelectorAll('[data-mirrored]').forEach((n) => n.remove())
    document.querySelectorAll('style, link[rel="stylesheet"]').forEach((n) => {
      const copy = doc.importNode(n, true) as HTMLElement
      if (n instanceof HTMLLinkElement) (copy as HTMLLinkElement).href = n.href
      copy.dataset.mirrored = ''
      doc.head.appendChild(copy)
    })
  }
  const attributes = () => {
    for (const a of Array.from(document.documentElement.attributes)) doc.documentElement.setAttribute(a.name, a.value)
  }
  styles()
  attributes()
  const head = new MutationObserver(styles)
  head.observe(document.head, { childList: true, subtree: true, characterData: true })
  const html = new MutationObserver(attributes)
  html.observe(document.documentElement, { attributes: true })
  return () => { head.disconnect(); html.disconnect() }
}

export function Popout({ page, label, icon, children }: { page: PageId; label: string; icon: IconName; children: ReactNode }) {
  const dock = useStore((s) => s.dockPage)
  const research = useStore((s) => s.researches.find((r) => r.slug === s.slug)?.name ?? s.slug ?? '')
  const [target, setTarget] = useState<{ body: HTMLElement; layer: HTMLElement; win: Window } | null>(null)
  const [pinned, setPinned] = useState(false)
  useEffect(() => {
    // the window code lives in Electron's main process, which an app started before this feature does not have
    if (window.pmr && !window.pmr.popout) {
      notifications.show({ message: 'Restart the app to open pages in their own window.' })
      dock(page)
      return
    }
    const win = window.open('', frameName(page), 'width=900,height=760')
    if (!win) { dock(page); return }
    const doc = win.document
    doc.head.innerHTML = ''
    doc.body.innerHTML = ''
    const base = doc.createElement('base')
    base.href = document.baseURI
    doc.head.appendChild(base)
    const stop = mirror(doc)
    doc.body.className = `${document.body.className} popout`
    const body = doc.createElement('div')
    body.className = 'popout-root'
    const layer = doc.createElement('div') // menus and dialogs of this window
    doc.body.append(body, layer)
    popouts.set(page, win)
    setTarget({ body, layer, win })
    // closing the window puts the page back; so does the app reloading or closing
    let gone = false
    const closed = window.setInterval(() => { if (win.closed && !gone) { gone = true; dock(page) } }, 400)
    // closing a window that is already gone throws, and that would take the whole app down with it
    const shut = () => { try { if (!win.closed) win.close() } catch { /* released */ } }
    const leave = shut
    window.addEventListener('beforeunload', leave)
    // menus close on a click outside them: Mantine listens for that on the app's document only
    const outside = (e: MouseEvent) => { if (!layer.contains(e.target as Node)) document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })) }
    doc.addEventListener('mousedown', outside, true)
    // what the main window shows (a paper's details, a question for the chat) brings it forward
    const unsubscribe = useStore.subscribe((s, before) => {
      if (doc.hasFocus() && ((s.focused && s.focused !== before.focused) || (s.pending && s.pending !== before.pending))) {
        if (window.pmr?.popout) void window.pmr.popout.focus('')
        else window.focus()
      }
    })
    return () => {
      gone = true
      window.clearInterval(closed)
      window.removeEventListener('beforeunload', leave)
      unsubscribe()
      stop()
      popouts.delete(page)
      shut()
      setTarget(null)
    }
  }, [page, dock])
  useEffect(() => { if (target) target.win.document.title = `${label} — ${research}` }, [target, label, research])
  if (!target) return null
  const pin = () => {
    void window.pmr?.popout?.pin(frameName(page), !pinned)
    setPinned(!pinned)
  }
  return createPortal(
    <MantineThemeProvider theme={{ components: { Portal: { defaultProps: { target: target.layer } } } }}>
      <header className="popout-bar">
        <Icon name={icon} size={14} />
        <span className="popout-name">{label}</span>
        <span className="popout-research">{research}</span>
        <Tooltip label="Back to the side panel">
          <ActionIcon variant="subtle" color="gray" ml="auto" onClick={() => dock(page)} aria-label="Back to the side panel"><Icon name="dock" size={15} /></ActionIcon>
        </Tooltip>
        {window.pmr?.popout && (
          <Tooltip label={pinned ? 'Stop keeping on top' : 'Keep on top'}>
            <ActionIcon variant={pinned ? 'light' : 'subtle'} color={pinned ? 'indigo' : 'gray'} onClick={pin} aria-pressed={pinned} aria-label="Keep on top"><Icon name="pin" size={15} /></ActionIcon>
          </Tooltip>
        )}
      </header>
      <div className="popout-page">{children}</div>
    </MantineThemeProvider>,
    target.body
  )
}
