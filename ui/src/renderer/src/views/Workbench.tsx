// The map or the PDF over the chat, opened by the agent to work on it together with the researcher.
import { Modal } from '@mantine/core'
import { useStore } from '../lib/store'
import { PapersPage } from './Explorer'
import { PdfPage } from './PdfPage'

export function Workbench() {
  const what = useStore((s) => s.workbench)
  return (
    <Modal opened={!!what} onClose={() => useStore.setState({ workbench: null })} size="90%"
      title={what === 'pdf' ? 'PDF' : 'Paper map'} styles={{ body: { height: '78vh', display: 'flex', flexDirection: 'column', padding: 0 } }}>
      {what === 'map' && <PapersPage inModal />}
      {what === 'pdf' && <PdfPage inModal />}
    </Modal>
  )
}
