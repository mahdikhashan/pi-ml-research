import { Alert, Center, MantineProvider, createTheme } from '@mantine/core'
import { Notifications, notifications } from '@mantine/notifications'
import { useEffect, useState } from 'react'
import { PaperDrawer } from './components/PaperDrawer'
import { TopBar } from './components/TopBar'
import { MANTINE_COLORS } from './lib/palette'
import { UpdateBar } from './components/UpdateBar'
import { WhatsNewModal } from './components/Updates'
import { connectWs, initApi } from './lib/api'
import { useStore } from './lib/store'
import { ThemeSync, colorSchemeManager } from './lib/theme'
import { PagesPanel, Popouts } from './views/PagesPanel'
import { Sidebar } from './views/trajectory/Sidebar'
import { Trajectory } from './views/trajectory/Trajectory'
import { TrajectoryDialogs } from './views/trajectory/Dialogs'
import { TrajContextMenu } from './views/trajectory/ContextMenu'
import { Welcome } from './views/Welcome'

const theme = createTheme({
  primaryColor: 'indigo', // clay: lib/palette.ts
  colors: MANTINE_COLORS,
  primaryShade: { light: 7, dark: 7 },
  white: '#fdfcfb',
  black: '#171e24',
  defaultRadius: 'sm',
  fontFamily: '"Inter", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
  // Every modal in the app shares the model picker's look: centered, rounded, dimmed backdrop, pop-in.
  components: {
    Modal: {
      defaultProps: {
        centered: true,
        radius: 'lg',
        shadow: 'xl',
        transitionProps: { transition: 'pop' },
        overlayProps: { backgroundOpacity: 0.45 },
      },
    },
  },
})

export function App() {
  const [boot, setBoot] = useState<{ ready: boolean; error?: string }>({ ready: false })
  useEffect(() => {
    initApi().then(({ error }) => {
      if (error) return setBoot({ ready: false, error })
      connectWs((e) => useStore.getState().handleEvent(e))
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
        // Boot screen: the app icon, larger than its title-bar/dock size, with the same horizontal
        // shimmer as the chat's "Working" line instead of a rotating spinner.
        <Center h="100%"><div className="boot-logo"><img src="./icon-256.png" alt="pi-ml-research is starting" /></div></Center>
      ) : (
        <Shell />
      )}
    </MantineProvider>
  )
}

// Drag-resize handle on the inner edge of a side region. Widths live in the store and persist.
function DragHandle({ side }: { side: 'rail' | 'pages' }) {
  const start = (e: React.MouseEvent) => {
    e.preventDefault()
    const startX = e.clientX
    const st = useStore.getState()
    const startW = side === 'rail' ? st.railWidth : st.pagesWidth
    const move = (ev: MouseEvent) => {
      const dx = ev.clientX - startX
      st.setPanelWidth(side, side === 'rail' ? startW + dx : startW - dx)
    }
    const up = () => {
      window.removeEventListener('mousemove', move)
      window.removeEventListener('mouseup', up)
    }
    window.addEventListener('mousemove', move)
    window.addEventListener('mouseup', up)
  }
  return <div className={`panel-resizer ${side}`} onMouseDown={start} role="separator" aria-orientation="vertical" aria-label="Resize panel" />
}

// The shell: [trajectory nav] [center: timeline or the PR-style chat feed] [pages]. Each side region
// opens/closes only from its TopBar icon (click), and its width is dragged on its inner edge. The
// dialogs, the step/branch right-click menu and the paper drawer are mounted once here.
function Shell() {
  const slug = useStore((s) => s.slug)
  const dlg = useStore((s) => s.dlg)
  const railPinned = useStore((s) => s.railPinned)
  const railWidth = useStore((s) => s.railWidth)
  const pagesPinned = useStore((s) => s.pagesPinned)
  const pagesWidth = useStore((s) => s.pagesWidth)
  const lastRemoved = useStore((s) => s.lastRemoved)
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

  return (
    <>
      <TopBar />
      <div className="shell" onClick={() => useStore.getState().set({ ctxMenu: null })}>
        {railPinned && (
          <div className="rail-region" style={{ width: railWidth }}>
            <Sidebar />
            <DragHandle side="rail" />
          </div>
        )}
        {!slug ? (
          <div className="workspace"><Welcome /></div>
        ) : (
          <>
            <div className="center">
              <Trajectory />
            </div>
            {pagesPinned && (
              <div className="pages-region" style={{ width: pagesWidth }}>
                <DragHandle side="pages" />
                <PagesPanel />
              </div>
            )}
          </>
        )}
        <PaperDrawer />
        <Popouts />
        <TrajectoryDialogs dlg={dlg} onClose={() => useStore.getState().set({ dlg: null })} />
        <TrajContextMenu />
      </div>
    </>
  )
}
