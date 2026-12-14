// The app's one icon set: Lucide line icons (thin strokes, like the Claude apps), picked by a
// semantic name so a screen asks for "settings" or "branch", never for a specific glyph.
// Add a name here before using a new icon; do not import from lucide-react elsewhere.
import {
  ArrowDown, ArrowLeft, ArrowUp, ArrowUpRight, BadgeCheck, Box, Brain, Check, ChevronDown, ChevronRight, CircleDot,
  Copy, Database, Diamond, Ellipsis, ExternalLink, FileCode, FileText, FlaskConical, GitBranch, GitCommitVertical, GitFork, GitMerge, Grid2x2, Hammer, Inbox, KeyRound, LayoutGrid, Link2,
  Maximize2, Microscope, Quote, WandSparkles, Package, PanelLeft, PanelRight, MessageCircle, MessageSquare, Minus, Palette, Pause, Pencil, Play, Plug, Plus,
  RefreshCw, Search, Settings, Share2, SkipBack, SkipForward, SlidersHorizontal, Sparkles, Square, SquareDashedMousePointer,
  Star, TriangleAlert, Undo2, X, type LucideIcon, type LucideProps,
  Pin, SquareArrowDownLeft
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
  files: FileCode,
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
  timeline: GitCommitVertical,
  more: Ellipsis,
  fork: GitFork,
  merge: GitMerge,
  checkout: Check,
  forkedFrom: ArrowUpRight,
  question: CircleDot,
  method: Box,
  dataset: Database,
  eval: FlaskConical,
  research: LayoutGrid,
  corpus: FileText,
  add: Plus,
  remove: Minus,
  restore: Undo2,
  link: Link2,
  analysis: Microscope,
  inbox: Inbox,
  cite: Quote,
  magic: WandSparkles,
  dock: SquareArrowDownLeft,
  pin: Pin,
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
