// The app's one icon set: Lucide line icons (thin strokes, like the Claude apps), picked by a
// semantic name so a screen asks for "settings" or "branch", never for a specific glyph.
// Add a name here before using a new icon; do not import from lucide-react elsewhere.
import {
  ArrowDown, ArrowLeft, ArrowUp, ArrowUpRight, BadgeCheck, BookOpen, Box, Brain, Check, ChevronDown, ChevronRight, CircleDot,
  Copy, Database, Diamond, ExternalLink, FileText, GitBranch, GitFork, GitMerge, Grid2x2, Hammer, KeyRound, LayoutGrid, Link2,
  Maximize2, Package, PanelLeft, PanelRight, MessageCircle, MessageSquare, Minus, Palette, Pause, Pencil, Play, Plug, Plus,
  RefreshCw, Route, Search, Settings, Share2, Sigma, SkipBack, SkipForward, SlidersHorizontal, Sparkles, Square, SquareDashedMousePointer,
  Star, TriangleAlert, Undo2, X, type LucideIcon, type LucideProps
} from 'lucide-react'

export const ICONS = {
  // app chrome
  chat: MessageSquare,
  settings: Settings,
  sliders: SlidersHorizontal,
  send: ArrowUp,
  download: ArrowDown,
  stop: Square,
  close: X,
  copy: Copy,
  back: ArrowLeft,
  external: ExternalLink,
  refresh: RefreshCw,
  chevronDown: ChevronDown,
  chevronRight: ChevronRight,
  check: Check,
  search: Search,
  // settings pages
  providers: KeyRound,
  agent: Sparkles,
  general: Settings,
  mcp: Plug,
  tools: Hammer,
  packages: Package,
  appearance: Palette,
  // map and graph
  boxSelect: SquareDashedMousePointer,
  fit: Maximize2,
  graph: Share2,
  gaps: Grid2x2,
  papers: FileText,
  categories: LayoutGrid,
  panelLeft: PanelLeft,
  panelRight: PanelRight,
  // annotations
  like: Star,
  comment: MessageCircle,
  // status
  verified: BadgeCheck,
  disputed: TriangleAlert,
  // playback
  play: Play,
  pause: Pause,
  stepBack: SkipBack,
  stepForward: SkipForward,
  // trajectory: branches and steps
  branch: GitBranch,
  fork: GitFork,
  merge: GitMerge,
  checkout: Check,
  forkedFrom: ArrowUpRight,
  question: CircleDot,
  method: Box,
  dataset: Database,
  learn: BookOpen,
  plan: Route,
  research: LayoutGrid,
  corpus: FileText,
  add: Plus,
  remove: Minus,
  restore: Undo2,
  link: Link2,
  analysis: Sigma,
  opportunity: Diamond,
  note: Pencil,
  thinking: Brain
} satisfies Record<string, LucideIcon>

export type IconName = keyof typeof ICONS

/** A Lucide icon by name: 16px, 1.75 stroke, decorative (aria-hidden) unless given a title via aria-label. */
export function Icon({ name, size = 16, strokeWidth = 1.75, ...rest }: { name: IconName } & LucideProps) {
  const C = ICONS[name]
  return <C size={size} strokeWidth={strokeWidth} aria-hidden={rest['aria-label'] ? undefined : true} focusable={false} {...rest} />
}
