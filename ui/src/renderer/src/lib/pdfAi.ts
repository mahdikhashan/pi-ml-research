// What the magic button found, per paper. It lives outside the viewer, so it is still there after another page was
// shown, and a reading in progress goes on. The backend keeps the pages it read, so they also come back after a restart.
import { create } from 'zustand'
import { api, enc } from './api'

export interface Region { id: string; kind: 'figure' | 'table' | 'formula' | 'algorithm'; rect: number[]; caption: string; text: string }
export interface Mark { kind: 'code' | 'question' | 'contribution'; text: string; url?: string; rects: number[][] }
export interface Citation { key: string; rects: number[][]; title: string; year?: number | null; arxiv?: string | null; entry: string }
export interface PageAi { page: number; regions: Region[]; marks: Mark[]; citations: Citation[]; authors: { name: string; rects: number[][] }[]; notes: string[] }
export interface PaperInfo { title: string; authors: string[]; venue: { name: string; source: string }; model_ready: boolean; pages: number }
/** A figure, table, formula or algorithm by the name "#" refers to it with. */
export interface PaperPart { name: string; kind: Region['kind']; page: number; caption: string; text: string }

export interface PaperAi { info: PaperInfo | null; pages: Record<number, PageAi>; items: PaperPart[]; running: number | null; status: string; shown: boolean; run: number; loaded: boolean }

export const NOTHING: PaperAi = { info: null, pages: {}, items: [], running: null, status: '', shown: true, run: 0, loaded: false }

export const usePdfAiStore = create<{ papers: Record<string, PaperAi> }>(() => ({ papers: {} }))

const key = (slug: string, paper: string) => `${slug}\n${paper}`
export const paperAi = (slug: string | null, paper: string | undefined) => (s: { papers: Record<string, PaperAi> }) => (slug && paper && s.papers[key(slug, paper)]) || NOTHING
const get = (slug: string, paper: string) => paperAi(slug, paper)(usePdfAiStore.getState())
const set = (slug: string, paper: string, next: Partial<PaperAi>) =>
  usePdfAiStore.setState((s) => ({ papers: { ...s.papers, [key(slug, paper)]: { ...get(slug, paper), ...next } } }))

/** Fetch what was read before (nothing is analysed). `refresh` asks again, for the parts of a reading just done. */
export async function loadPdfAi(slug: string, paper: string, refresh = false) {
  if (get(slug, paper).loaded && !refresh) return
  set(slug, paper, { loaded: true })
  try {
    const c = await api.get<{ info: PaperInfo | null; pages: Record<number, PageAi>; items: PaperPart[] }>(`/api/r/${slug}/pdf/ai?paper=${enc(paper)}`)
    const now = get(slug, paper)
    set(slug, paper, { info: now.info ?? c.info, pages: { ...c.pages, ...now.pages }, items: c.items })
  } catch {
    set(slug, paper, { loaded: false }) // no PDF, or the backend is not up: ask again next time
  }
}

export function stopPdfAi(slug: string, paper: string) {
  set(slug, paper, { run: get(slug, paper).run + 1, running: null, status: '' })
}

export const togglePdfAi = (slug: string, paper: string) => set(slug, paper, { shown: !get(slug, paper).shown })

/** Reads the paper page by page (results are cached by the backend), showing where it is. */
export async function startPdfAi(slug: string, paper: string) {
  const mine = get(slug, paper).run + 1
  const current = () => get(slug, paper).run === mine
  set(slug, paper, { run: mine, shown: true })
  try {
    set(slug, paper, { status: 'Reading the paper…' })
    const info = get(slug, paper).info ?? await api.get<PaperInfo>(`/api/r/${slug}/pdf/ai/info?paper=${enc(paper)}`)
    if (!current()) return
    set(slug, paper, { info })
    if (!info.model_ready) {
      set(slug, paper, { status: 'Getting the layout model (124 MB, only once)…' })
      await api.post(`/api/r/${slug}/pdf/ai/model`).catch(() => undefined) // without it, the text features still work
    }
    let failures = 0
    for (let n = 1; n <= info.pages; n++) {
      if (!current()) return
      if (get(slug, paper).pages[n]) continue
      set(slug, paper, { running: n, status: `Page ${n} of ${info.pages}` })
      try {
        const p = await api.get<PageAi>(`/api/r/${slug}/pdf/ai/page?paper=${enc(paper)}&page=${n}`)
        if (!current()) return
        set(slug, paper, { pages: { ...get(slug, paper).pages, [n]: p } })
        failures = 0
      } catch (e) {
        if (++failures >= 3) throw e // not one odd page: something is wrong
      }
    }
    set(slug, paper, { running: null, status: '' })
    void loadPdfAi(slug, paper, true)
  } catch (e) {
    if (current()) set(slug, paper, { running: null, status: `Stopped: ${String((e as Error).message ?? e).slice(0, 160)}` })
  }
}
