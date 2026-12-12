// Right-click menu for trajectory steps and branches — raised by the center step list and the nav
// rail's branch rows, mounted once at the shell level (store.ctxMenu holds its position and target).
import { Text } from '@mantine/core'
import { notifications } from '@mantine/notifications'
import { api } from '../../lib/api'
import { useStore } from '../../lib/store'
import { headsByStep, shortId } from '../../lib/trajectory'
import type { Branch } from '../../lib/types'

export function TrajContextMenu() {
  const menu = useStore((s) => s.ctxMenu)
  const t = useStore((s) => s.trajectory)
  const slug = useStore((s) => s.slug)
  if (!menu || !t || !slug) return null
  const s = useStore.getState()
  const step = menu.stepId
    ? t.steps.find((x) => x.id === menu.stepId)
    : t.steps.find((x) => x.id === t.branches.find((b) => b.name === menu.branchName)?.head)
  const branch = menu.branchName
    ? t.branches.find((b) => b.name === menu.branchName)
    : step ? headsByStep(t)[step.id]?.find((b) => b.name !== t.checked_out) : undefined
  const close = () => s.set({ ctxMenu: null })
  const like = async (b: Branch) => {
    close()
    try { await api.post(`/api/r/${slug}/annotations`, { target: { type: 'branch', id: b.name }, kind: 'like' }); await s.refreshTrajectory() }
    catch (e) { notifications.show({ color: 'red', title: 'Could not like', message: String((e as Error).message) }) }
  }
  return (
    <div className="ctx-menu" style={{ left: menu.x, top: menu.y }} onClick={(e) => e.stopPropagation()}>
      <Text size="xs" c="dimmed" px={10} py={4} truncate maw={260}>{menu.branchName ? `Branch ${menu.branchName}` : step ? `${shortId(step.id)} ${step.title}` : ''}</Text>
      {branch && branch.name !== t.checked_out && <button onClick={() => { close(); s.openDialog({ kind: 'checkout', branch: branch.name }) }}>Check out {branch.name}</button>}
      {branch && branch.name !== 'main' && !branch.merged_into && <button onClick={() => { close(); s.openDialog({ kind: 'merge', branch: branch.name }) }}>Merge {branch.name} into main</button>}
      {menu.branchName && branch && <button onClick={() => like(branch)}>Like {branch.name}</button>}
      {menu.branchName && <button onClick={() => { s.selectStep(menu.branchName!); close() }}>Comment on {menu.branchName}…</button>}
      {step && step.id !== t.tip && <button onClick={async () => { close(); await s.previewStep(step.id); s.openPage('papers') }}>Preview in Explorer</button>}
      {step && <button onClick={() => { close(); s.openDialog({ kind: 'branch', from: step.id }) }}>New branch from here…</button>}
      {step && <button onClick={() => { close(); s.openDialog({ kind: 'question', from: step.id }) }}>Ask a question from here…</button>}
      {step && <button onClick={() => { close(); s.openDialog({ kind: 'method', from: step.id }) }}>Add a method from here…</button>}
      {step && <button onClick={() => { close(); s.openDialog({ kind: 'dataset', from: step.id }) }}>Add a dataset from here…</button>}
      {step && <button onClick={() => { close(); s.openDialog({ kind: 'eval', from: step.id }) }}>Add an eval from here…</button>}
      {step && <button onClick={() => { close(); s.openDialog({ kind: 'fork', from: step.id }) }}>Fork research from here…</button>}
    </div>
  )
}
