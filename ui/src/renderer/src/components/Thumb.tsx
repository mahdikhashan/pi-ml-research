// An attached image in the chat (a pasted figure, a formula picked in a PDF): a small thumbnail that
// opens at full size.
import { Modal, UnstyledButton } from '@mantine/core'
import { useState } from 'react'

export function Thumb({ src }: { src: string }) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <UnstyledButton className="thumb-button" aria-label="Open image" onClick={() => setOpen(true)}>
        <img className="thumb" src={src} alt="" />
      </UnstyledButton>
      <Modal opened={open} onClose={() => setOpen(false)} size="auto" centered zIndex={500} title="Attached image">
        {/* on white: a formula cropped from a page has dark ink, unreadable on a dark theme */}
        <img className="thumb-full" src={src} alt="Attached image" />
      </Modal>
    </>
  )
}
