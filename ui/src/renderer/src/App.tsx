import { Alert, Center, Drawer, Loader, MantineProvider, createTheme } from '@mantine/core'
import { useMediaQuery } from '@mantine/hooks'
import { Notifications, notifications } from '@mantine/notifications'
import { useEffect, useState } from 'react'
import { Panel, PanelGroup, PanelResizeHandle } from 'react-resizable-panels'
import { ChatPanel } from './components/ChatPanel'
import { TopBar } from './components/TopBar'
import { UpdateBar } from './components/UpdateBar'
import { WhatsNewModal } from './components/Updates'
import { connectWs, initApi } from './lib/api'
import { useStore } from './lib/store'
import { ThemeSync, colorSchemeManager } from './lib/theme'
import { Explorer } from './views/Explorer'
import { Lineage } from './views/Lineage'
import { Welcome } from './views/Welcome'

const theme = createTheme({ primaryColor: 'indigo', defaultRadius: 'sm', fontFamily: '-apple-system, BlinkMacSystemFont, "Inter", "Segoe UI", sans-serif' })

export function App() {
  const [boot, setBoot] = useState<{ ready: boolean; error?: string }>({ ready: false })
  useEffect(() => {
    initApi().then(({ error }) => {
      if (error) return setBoot({ ready: false, error })
      connectWs((e) => useStore.getState().handleEvent(e), (ok) => useStore.setState({ connected: ok }))
      useStore.getState().loadResearches().then(() => setBoot({ ready: true }), (e) => setBoot({ ready: false, error: String(e) }))
    })
  }, [])
  return (
    <MantineProvider theme={theme} defaultColorScheme="auto" colorSchemeManager={colorSchemeManager}>
      <ThemeSync />
      <Notifications position="bottom-right" />
      {/* First row of the window (above the TopBar), outside the boot gate: an update can still be
          installed when the backend fails to start. #root is a flex column (styles.css). */}
      <UpdateBar />
      <WhatsNewModal />
      {boot.error ? (
        <Center h="100%"><Alert color="red" title="Backend not available" maw={520}>{boot.error}</Alert></Center>
      ) : !boot.ready ? (
        <Center h="100%"><Loader /></Center>
      ) : (
        <Shell />
      )}
    </MantineProvider>
  )
}

function Shell() {
  const narrow = useMediaQuery('(max-width: 900px)')
  const chatOpen = useStore((s) => s.chat.open)
  const slug = useStore((s) => s.slug)
  const view = useStore((s) => s.view)
  const lastRemoved = useStore((s) => s.lastRemoved)
  const setChat = (open: boolean) => {
    localStorage.setItem('pmr.chatOpen', open ? '1' : '0')
    useStore.setState((s) => ({ chat: { ...s.chat, open } }))
  }
  useEffect(() => {
    if (!lastRemoved) return
    const id = lastRemoved
    notifications.show({
      id: `rm-${id}`, autoClose: 8000, title: 'Removed from research',
      message: (
        <span>{useStore.getState().nodes[id]?.label || id} — <a href="#" onClick={(e) => { e.preventDefault(); useStore.getState().restoreNode(id); notifications.hide(`rm-${id}`) }}>Undo</a></span>
      )
    })
  }, [lastRemoved])

  const workspace = !slug ? <Welcome /> : view === 'explorer' ? <Explorer /> : <Lineage />
  return (
    <>
      <TopBar onToggleChat={() => setChat(!chatOpen)} />
      <div className="shell">
        {narrow ? (
          <>
            <div className="workspace">{workspace}</div>
            <Drawer opened={chatOpen} onClose={() => setChat(false)} position="left" size="90%" withCloseButton={false} padding={0}
              styles={{ body: { height: '100%' }, content: { display: 'flex' } }}>
              <div style={{ height: '100vh', width: '100%' }}><ChatPanel onClose={() => setChat(false)} /></div>
            </Drawer>
          </>
        ) : (
          <PanelGroup direction="horizontal" autoSaveId="pmr.layout">
            {chatOpen && (
              <>
                <Panel id="chat" order={1} defaultSize={30} minSize={18} maxSize={60}>
                  <ChatPanel onClose={() => setChat(false)} />
                </Panel>
                <PanelResizeHandle className="resize-handle" />
              </>
            )}
            <Panel id="workspace" order={2} minSize={35}>
              <div className="workspace">{workspace}</div>
            </Panel>
          </PanelGroup>
        )}
      </div>
    </>
  )
}
