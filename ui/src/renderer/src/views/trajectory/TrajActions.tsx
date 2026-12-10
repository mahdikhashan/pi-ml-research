// The trajectory actions (New branch, Ask question, Add method, Fork, Merge, Checkout) — shown in
// the top toolbar and again at the end of the chat so the user can pick their next step.
import { Button, Tooltip } from '@mantine/core'
import { useStore } from '../../lib/store'
import { headsByStep, shortId } from '../../lib/trajectory'
import { Icon, type IconName } from '../../components/Icon'

export function TrajActions() {
  const t = useStore((s) => s.trajectory)!
  const selected = useStore((s) => s.selectedStep)
  const from = selected ?? undefined
  const heads = headsByStep(t)
  const selHead = selected ? heads[selected]?.find((b) => b.name !== t.checked_out) : undefined
  const open = (kind: Parameters<ReturnType<typeof useStore.getState>['openDialog']>[0]['kind']) => useStore.getState().openDialog({ kind, from })
  const Tool = ({ icon, label, tip, onClick, disabled }: { icon: IconName; label: string; tip: string; onClick: () => void; disabled?: boolean }) => (
    <Tooltip label={tip} openDelay={400}>
      <Button size="compact-sm" variant="subtle" color="gray" onClick={onClick} disabled={disabled} leftSection={<Icon name={icon} size={15} className="tool-icon" />}>{label}</Button>
    </Tooltip>
  )
  return (
    <div className="traj-actions">
      <Tool icon="branch" label="New branch" tip={selected ? `New branch from ${shortId(selected)}` : 'New branch from the tip'} onClick={() => open('branch')} />
      <Tool icon="question" label="Ask question" tip="Ask your own question: opens a q/ branch" onClick={() => open('question')} />
      <Tool icon="method" label="Add method" tip="Define a method: opens an m/ branch" onClick={() => open('method')} />
      <Tool icon="fork" label="Fork" tip={selected ? `Fork the research at ${shortId(selected)}` : 'Fork the research at the tip'} onClick={() => open('fork')} />
      <Tool icon="merge" label="Merge" tip="Merge a branch into main" onClick={() => useStore.getState().openDialog({ kind: 'merge', branch: selHead?.name ?? (t.checked_out !== 'main' ? t.checked_out : undefined) })}
        disabled={!t.branches.some((b) => b.name !== 'main')} />
      <Tool icon="checkout" label="Checkout" tip={selHead ? `Check out ${selHead.name}` : 'Check out a branch'} onClick={() => useStore.getState().openDialog({ kind: 'checkout', branch: selHead?.name })} />
    </div>
  )
}
