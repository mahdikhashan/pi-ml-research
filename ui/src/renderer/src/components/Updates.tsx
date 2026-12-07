// Update UI outside the settings: the release-notes modal, shown as "What's new" once after an
// update and as a preview of the prepared update from the update bar (UpdateBar.tsx).
import { Anchor, Button, Group, Modal, ScrollArea, Text } from '@mantine/core'
import { useEffect, useState } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import type { WhatsNew } from '../lib/api'
import { openExternal, updatesBridge } from '../lib/updates'

// Links in release notes open in the browser, never inside the app window.
function ExternalLink({ href, children }: { href?: string; children?: React.ReactNode }) {
  return <a href={href} onClick={(e) => { e.preventDefault(); if (href) openExternal(href) }}>{children}</a>
}

/**
 * Release notes of one version. mode "whats-new": the version now running (after an update);
 * "preview": the prepared update, opened from the update bar.
 */
export function ReleaseNotesModal({ info, onClose, mode = 'whats-new' }: { info: WhatsNew | null; onClose: () => void; mode?: 'whats-new' | 'preview' }) {
  const title = mode === 'preview' ? `Release notes for pi-ml-research ${info?.version ?? ''}` : `What's new in pi-ml-research ${info?.version ?? ''}`
  return (
    <Modal opened={!!info} onClose={onClose} title={<Text fw={600}>{title}</Text>} size="lg">
      {info && (
        <>
          <ScrollArea.Autosize mah="60vh">
            {info.notes ? (
              <div className="release-notes"><ReactMarkdown remarkPlugins={[remarkGfm]} components={{ a: ExternalLink }}>{info.notes}</ReactMarkdown></div>
            ) : (
              <Text size="sm">
                See the <Anchor size="sm" onClick={() => openExternal(info.url)}>release on GitHub</Anchor>.
              </Text>
            )}
          </ScrollArea.Autosize>
          <Group justify="flex-end" mt="md"><Button onClick={onClose}>Close</Button></Group>
        </>
      )}
    </Modal>
  )
}

export function WhatsNewModal() {
  const [info, setInfo] = useState<WhatsNew | null>(null)
  useEffect(() => {
    updatesBridge()?.whatsNew().then(setInfo, () => undefined)
  }, [])
  return <ReleaseNotesModal info={info} onClose={() => setInfo(null)} />
}
