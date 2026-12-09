// The app's one icon set: Lucide line icons (thin strokes, like the Claude apps), picked by a
// semantic name so a screen asks for "settings" or "branch", never for a specific glyph.
// Add a name here before using a new icon; do not import from lucide-react elsewhere.
import {
  ArrowLeft, ArrowUp, ArrowUpRight, BadgeCheck, Box, Check, ChevronDown, ChevronRight, CircleDot,
  Diamond, ExternalLink, FileText, GitBranch, GitFork, GitMerge, Hammer, KeyRound, LayoutGrid, Link2,
  Maximize2, Package, MessageCircle, MessageSquare, Minus, Palette, Pause, Pencil, Play, Plug, Plus,
  RefreshCw, Search, Settings, Sigma, SkipBack, SkipForward, Sparkles, Square, SquareDashedMousePointer,
  Star, TriangleAlert, Undo2, X, type LucideIcon, type LucideProps
} from 'lucide-react'

export const ICONS = {
  // app chrome
  chat: MessageSquare,
  settings: Settings,
  send: ArrowUp,
  stop: Square,
  close: X,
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
  research: LayoutGrid,
  corpus: FileText,
  add: Plus,
  remove: Minus,
  restore: Undo2,
  link: Link2,
  analysis: Sigma,
  opportunity: Diamond,
  note: Pencil
} satisfies Record<string, LucideIcon>

export type IconName = keyof typeof ICONS

/** A Lucide icon by name: 16px, 1.75 stroke, decorative (aria-hidden) unless given a title via aria-label. */
export function Icon({ name, size = 16, strokeWidth = 1.75, ...rest }: { name: IconName } & LucideProps) {
  const C = ICONS[name]
  return <C size={size} strokeWidth={strokeWidth} aria-hidden={rest['aria-label'] ? undefined : true} focusable={false} {...rest} />
}
