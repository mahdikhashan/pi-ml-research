// Update UI outside the settings: the "ready" toast and the "What's new" modal after an update.
import { Anchor, Button, CloseButton, Group, Modal, Paper, ScrollArea, Text } from '@mantine/core'
import { useEffect, useState } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import type { WhatsNew } from '../lib/api'
import { initUpdates, openExternal, restartToUpdate, updatesBridge, useUpdates } from '../lib/updates'

export function UpdateToast() {
  const u = useUpdates((s) => s.state)
  const dismissed = useUpdates((s) => s.dismissed)
  useEffect(initUpdates, [])
  if (!u || u.status !== 'ready' || !u.latest || dismissed === u.latest) return null
  return (
    <Paper className="update-toast" shadow="md" withBorder radius="md" px="md" py={8}>
      <Group gap="sm" wrap="nowrap">
        <Text size="sm">pi-ml-research {u.latest} is ready — restart to finish installing.</Text>
        <Button size="xs" onClick={restartToUpdate}>Restart</Button>
        <CloseButton size="sm" aria-label="Close" onClick={() => useUpdates.setState({ dismissed: u.latest! })} />
      </Group>
    </Paper>
  )
}

// Links in release notes open in the browser, never inside the app window.
function ExternalLink({ href, children }: { href?: string; children?: React.ReactNode }) {
  return <a href={href} onClick={(e) => { e.preventDefault(); if (href) openExternal(href) }}>{children}</a>
}

export function WhatsNewModal() {
  const [info, setInfo] = useState<WhatsNew | null>(null)
  useEffect(() => {
    updatesBridge()?.whatsNew().then(setInfo, () => undefined)
  }, [])
  return (
    <Modal opened={!!info} onClose={() => setInfo(null)} title={<Text fw={600}>What's new in pi-ml-research {info?.version}</Text>} size="lg">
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
          <Group justify="flex-end" mt="md"><Button onClick={() => setInfo(null)}>Close</Button></Group>
        </>
      )}
    </Modal>
  )
}
