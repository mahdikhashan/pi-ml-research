// Suggested names for a new research, e.g. "Sparse Attention Probes". One suggestion lives for the
// whole app session (it does not change each time the dialog opens); it is replaced only after a
// research is created with it, so the next one gets a fresh name.

const QUALITIES = [
  'Sparse', 'Latent', 'Robust', 'Contrastive', 'Causal', 'Efficient', 'Adaptive', 'Recurrent', 'Equivariant',
  'Probabilistic', 'Self-Supervised', 'Multimodal', 'Low-Rank', 'Hierarchical', 'Federated', 'Bayesian', 'Generative',
  'Distilled', 'Quantized', 'Continual', 'Few-Shot', 'Spectral', 'Diffusion', 'Graph', 'Mechanistic', 'Scalable'
]
const SUBJECTS = [
  'Attention', 'Representation', 'Retrieval', 'Reasoning', 'Embedding', 'Transformer', 'Policy', 'Gradient', 'Kernel',
  'Tokenizer', 'Reward', 'Memory', 'Alignment', 'Routing', 'Planning', 'Curriculum', 'Uncertainty', 'Optimizer',
  'Encoder', 'World Model', 'Feature', 'Circuit', 'Benchmark', 'Agent'
]
const KINDS = [
  'Probes', 'Study', 'Atlas', 'Survey', 'Ablations', 'Frontier', 'Lab', 'Map', 'Notes', 'Baselines', 'Dynamics',
  'Scaling', 'Gaps', 'Trails', 'Field Guide'
]

const pick = <T,>(xs: readonly T[]) => xs[Math.floor(Math.random() * xs.length)]

/** A new random name, avoiding `taken` (case-insensitive) when it can. */
export function generateResearchName(taken: Iterable<string> = []): string {
  const used = new Set([...taken].map((x) => x.trim().toLowerCase()))
  let name = ''
  for (let i = 0; i < 20; i++) {
    name = `${pick(QUALITIES)} ${pick(SUBJECTS)} ${pick(KINDS)}`
    if (!used.has(name.toLowerCase())) break
  }
  return name
}

let current: string | null = null

/** This session's suggestion; the same value until `consumeResearchName` is called. */
export function suggestedResearchName(taken: Iterable<string> = []): string {
  if (!current) current = generateResearchName(taken)
  return current
}

/** Call after a research was created with the suggestion: the next call gets a new one. */
export function consumeResearchName(): void {
  current = null
}
