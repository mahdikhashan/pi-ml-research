# Lineage and trajectory

## Lineage graph

**Graph** shows papers, methods, datasets and tasks as a graph. A method links to the paper it comes from, so you can trace what a paper builds on and who builds on it.

- Click a paper to highlight every path through it, ancestors and descendants. The rest dims, and the selection becomes the chat's context.
- Right-click a node to open it.
- The **basis** filter shows only one kind of link: citation, method, dataset, task or similarity. Similarity links are computed on demand and drawn dashed.

## Trajectory: a history like git

Every change to a research is a **step**: a paper added, a paper removed, an analysis finished, a question asked, a method added. Steps form a history with parents, like commits.

| In git | Here |
|---|---|
| Repository | A research |
| Commit | A step |
| Branch | A line of inquiry |
| HEAD | The branch you have checked out; its newest step is the **tip** |
| Fork | A new research that starts from a step |

The centre of the window shows the history. Switch between **Timeline** (the step list, with a lane graph like a git client) and **Conversation** (the chat). Select a step to see what it changed, its links, and the comments on it. **Preview in Explorer** shows how the research looked at that step without changing anything.

## Branches

Use **New…** in the top bar, or ask the chat:

- **New branch** for a line of inquiry;
- **Ask a question** opens a branch for your own question;
- **Add a method**, **Add a dataset** or **Add an eval** open a branch for it, linked to the papers it builds on;
- **Fork this research** starts a new research from a step.

Check out another branch to replace the workspace with that branch's state, and **merge** one into another to bring its work back. Papers and removals combine; the later step wins.

## Comments and likes

You can comment on and like a step, branch, question or opportunity. They are stored with the research and do not change its state. Your name is a setting.

## Changes the agent proposes

When the chat wants to create a branch, add a method, remove a paper or change anything else, it proposes it and asks you under the reply. Nothing changes until you approve.
