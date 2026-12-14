// ask_judge waits for the researcher: the card names the model that would judge, and nothing is spent until they say yes.
import { useState } from 'react'
import { AskCard } from '../../components/AskCard'
import type { ChatPart } from '../../lib/types'

export interface JudgeWait { call: string; name: string; model: string; question: string }

/** The judge call this reply is waiting on, if its last one is. */
export function judgeWaitOf(parts: ChatPart[]): JudgeWait | null {
  for (let i = parts.length - 1; i >= 0; i--) {
    const p = parts[i]
    if (p.kind !== 'tool' || !/ask_judge$/.test(p.name) || !p.output) continue
    try {
      const out = JSON.parse(p.output)
      if (out.waiting !== 'approval') return null
      return { call: p.id, name: String(out.name ?? out.judge), model: String(out.judge), question: String((p.input as { question?: string })?.question ?? '') }
    } catch {
      return null // the judge failed: nothing to accept
    }
  }
  return null
}

const KEY = 'pmr.judge'
const decided = (): Record<string, 'yes' | 'no'> => { try { return JSON.parse(localStorage.getItem(KEY) || '{}') } catch { return {} } }

export function JudgeAsk({ wait, open, send }: {
  wait: JudgeWait
  /** Still the last reply: an older card is not asked again. */
  open: boolean
  send: (text: string, extra?: Record<string, unknown>) => Promise<void>
}) {
  const [state, setState] = useState(() => decided()[wait.call])
  if (state || !open) return null
  const decide = (yes: boolean) => {
    const what = yes ? 'yes' : 'no'
    localStorage.setItem(KEY, JSON.stringify(Object.fromEntries([...Object.entries(decided()).slice(-199), [wait.call, what]])))
    setState(what)
    void send(yes ? `Yes, have ${wait.name} judge it. Call ask_judge again and carry on.` : 'Skip the judge: carry on without it, and say the work was not judged.', yes ? { approved_judge: true } : undefined)
  }
  return (
    <AskCard
      about={<><span title={wait.model}>{wait.name}</span> would check this work: one call to that model.{wait.question ? ` It is asked: ${wait.question.length > 200 ? `${wait.question.slice(0, 197)}…` : wait.question}` : ''}</>}
      question={`Have ${wait.name} judge it?`}
      yes="Yes, judge it"
      onYes={() => decide(true)}
      onNo={() => decide(false)}
      shortcut
    />
  )
}
