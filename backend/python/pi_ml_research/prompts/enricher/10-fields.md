## Fields

- `research_problem`: the problem the paper addresses, in one sentence, stated independently of its solution, so two papers with different methods on the same problem get similar sentences.
- `domains`: broad research areas ("computer vision", "reinforcement learning"). `tasks`: the concrete tasks ("semantic segmentation", "offline policy learning").
- `methods`: methods or algorithms the paper proposes, extends or builds its approach on. Use the common name ("contrastive learning", "diffusion models"), not a paraphrase. Leave out generic tools (Adam, dropout).
- `architectures`: model families the paper uses or proposes ("vision transformer", "graph neural network").
- `datasets`, `metrics`: only those named in the text.
- `experimental_setup`: one or two sentences on what was evaluated on what, only if the abstract says so.
- `contributions`: what the paper says it contributes, one short phrase each, in the paper's own terms.
- `confidence`: 0 to 1, how well the abstract alone supports these fields.
