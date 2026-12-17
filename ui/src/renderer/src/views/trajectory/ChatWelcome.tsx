// What an empty chat shows: a greeting and a few ways to start. A suggestion fills the box (it never sends), so
// the researcher finishes the sentence; "Add papers" opens the dialog.
import { Text } from '@mantine/core'
import { Icon, type IconName } from '../../components/Icon'
import { useSettings } from '../../lib/settings'

const STARTERS: { icon: IconName; label: string; text?: string }[] = [
  { icon: 'opportunity', label: 'Find gaps worth a paper', text: 'Which gaps here are worth a paper?' },
  { icon: 'papers', label: 'Add papers to this research' },
  { icon: 'search', label: 'Search the literature', text: 'Search the literature for ' },
  { icon: 'graph', label: 'Trace the lineage of a paper', text: 'Show me the lineage of the selected paper' },
  { icon: 'files', label: 'Reproduce a paper', text: '/reproduce ' }
]

export function ChatWelcome({ onPick, onAddPapers }: { onPick: (text: string) => void; onAddPapers: () => void }) {
  const name = useSettings((s) => s.settings?.user_name?.trim())
  return (
    <div className="chat-welcome">
      <h2>{name && name !== 'you' ? `Welcome, ${name}!` : 'Welcome!'}</h2>
      <p>I’m here to help you read, compare and find gaps in the literature. What would you like to do?</p>
      <div className="chat-welcome-starters">
        {STARTERS.map((x) => (
          <button key={x.label} type="button" className="chat-welcome-chip" onClick={() => (x.text ? onPick(x.text) : onAddPapers())}>
            <Icon name={x.icon} size={15} />{x.label}
          </button>
        ))}
      </div>
      <Text size="xs" c="dimmed" mt="md">The chat sees what you have open (pages, selection, focused paper). Paste or drop figures and tables as images.</Text>
    </div>
  )
}
