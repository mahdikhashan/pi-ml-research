// The paper open in the PDF page, as chat context. By default a message is about it; something the researcher
// selects (a part of the paper, or a paper or node elsewhere) takes over.
import type { ChatMsg } from './types'

export interface PdfContext { id: string; title: string; [field: string]: unknown }

type Context = Record<string, any>

/** What the composer says will go with the message. */
export function contextLabel(ctx: Context): string {
  if (ctx.selected_part) return `${ctx.selected_part.label} · p. ${ctx.selected_part.page}`
  if (ctx.focused?.label) return ctx.focused.label
  if (ctx.selection?.length) return `${ctx.selection.length} selected`
  if (ctx.active_pdf) return `PDF · ${ctx.active_pdf.title}`
  return 'trajectory'
}

/** Add the paper's facts to a message the first time this chat is about it; later messages only name it. */
export function withPdfFacts(ctx: Context, messages: ChatMsg[], known: Record<string, PdfContext>): Context {
  const pdf = ctx.active_pdf
  const somethingElse = ctx.focused || ctx.selection?.length
  if (!pdf || somethingElse || !known[pdf.id]) return ctx
  const told = messages.some((m) => m.context?.pdf_facts?.id === pdf.id)
  return told ? ctx : { ...ctx, pdf_facts: known[pdf.id] }
}
