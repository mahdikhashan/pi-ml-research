// Full-width bar in the window's title-bar row: "pi-ml-research vX is out with …", Release notes,
// Download or Restart now, ×. Shown when a newer version is found or prepared ("ready"); a slim progress variant while one
// downloads. Closing it hides it for that version only (localStorage); a newer version shows again.
import { Button, CloseButton, Progress, Text } from '@mantine/core'
import { useEffect, useState } from 'react'
import type { WhatsNew } from '../lib/api'
import { dismissUpdate, downloadUpdate, initUpdates, openExternal, restartToUpdate, updateSentence, updatesBridge, useUpdates } from '../lib/updates'
import { ReleaseNotesModal } from './Updates'

function RefreshIcon() {
  return (
    <svg className="update-bar-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M20 11a8.1 8.1 0 0 0-15.5-2m-.5-4v4h4" />
      <path d="M4 13a8.1 8.1 0 0 0 15.5 2m.5 4v-4h-4" />
    </svg>
  )
}

export function UpdateBar() {
  const u = useUpdates((s) => s.state)
  const dismissed = useUpdates((s) => s.dismissed)
  const lastReady = useUpdates((s) => s.lastReady)
  const hiddenDownload = useUpdates((s) => s.hiddenDownload)
  const [notes, setNotes] = useState<WhatsNew | null>(null)
  useEffect(initUpdates, [])
  if (!u?.latest) return null

  // A periodic re-check of the same prepared version must not make the bar flicker.
  const ready = u.status === 'ready' || (u.status === 'checking' && lastReady === u.latest)
  const downloading = u.status === 'downloading' && hiddenDownload !== u.latest
  const offered = u.status === 'available' && dismissed !== u.latest
  if (!(ready && dismissed !== u.latest) && !offered && !downloading) return null
  const version = u.latest

  if (downloading) {
    const pct = u.progress ?? 0
    return (
      <div className="update-bar" role="status">
        <RefreshIcon />
        <Text size="sm" className="update-bar-text">Downloading pi-ml-research v{version}… {pct}%</Text>
        <Progress value={pct} size="sm" w={160} className="update-bar-progress" aria-label="Download progress" />
        <div className="update-bar-actions">
          <CloseButton size="sm" aria-label="Hide" onClick={() => useUpdates.setState({ hiddenDownload: version })} />
        </div>
      </div>
    )
  }

  const showNotes = async () => {
    const b = updatesBridge()
    const info = b?.notes ? await b.notes().catch(() => null) : null
    if (info) setNotes(info)
    else openExternal(u.releaseNotesUrl)
  }
  const sentence = updateSentence(version, u.summary)
  return (
    <div className="update-bar" role="status">
      <RefreshIcon />
      <Text size="sm" className="update-bar-text" title={sentence}>{sentence}</Text>
      <div className="update-bar-actions">
        <a href={u.releaseNotesUrl} className="update-bar-link" onClick={(e) => { e.preventDefault(); void showNotes() }}>Release notes</a>
        {offered
          ? <Button size="xs" variant="default" onClick={() => { useUpdates.setState({ hiddenDownload: null }); void downloadUpdate() }}>Download</Button>
          : <Button size="xs" variant="default" onClick={restartToUpdate}>Restart now</Button>}
        <CloseButton size="sm" aria-label="Dismiss" onClick={() => dismissUpdate(version)} />
      </div>
      <ReleaseNotesModal mode="preview" info={notes} onClose={() => setNotes(null)} />
    </div>
  )
}
