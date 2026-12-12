// A question that waits on the researcher: what it is about, the question, a primary answer (⌘↩) and a way to
// say no. Shown at the end of the reply that asks.
import { CloseButton, Text, UnstyledButton } from '@mantine/core'
import { useEffect, useRef, type ReactNode } from 'react'

export function AskCard({ about, question, yes, onYes, onNo, more, disabled, shortcut = true }: {
  about: ReactNode; question: string; yes: string; onYes: () => void; onNo: () => void
  /** A quieter third choice, at the right. */
  more?: { label: string; onClick: () => void }
  disabled?: boolean
  /** Only one card on screen should answer ⌘↩. */
  shortcut?: boolean
}) {
  const act = useRef(onYes)
  act.current = onYes
  useEffect(() => {
    if (!shortcut || disabled) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Enter' || !(e.metaKey || e.ctrlKey)) return
      // a half-written message keeps the key for itself
      const el = document.activeElement
      if ((el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement) && el.value.trim()) return
      e.preventDefault()
      act.current()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [shortcut, disabled])
  const mac = /Mac/i.test(navigator.platform)
  return (
    <div className="ask-card" role="group" aria-label={question}>
      <CloseButton className="ask-close" size="sm" onClick={onNo} aria-label="Dismiss" />
      <Text size="sm" c="dimmed" pr={28}>{about}</Text>
      <Text size="sm" mt={10}>{question}</Text>
      <div className="ask-actions">
        <UnstyledButton className="ask-yes" disabled={disabled} onClick={onYes}>
          {yes}{shortcut && <span className="ask-keys">{mac ? '⌘ ↩' : 'Ctrl ↩'}</span>}
        </UnstyledButton>
        <UnstyledButton className="ask-no" onClick={onNo}>Not now</UnstyledButton>
        {more && <UnstyledButton className="ask-more" onClick={more.onClick}>{more.label}</UnstyledButton>}
      </div>
    </div>
  )
}
