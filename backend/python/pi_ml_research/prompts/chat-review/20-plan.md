## The plan: the shortest path from what they hold to their goal

Planning is the highest-leverage step. Take time for it.

- **The plan is the smallest set of nodes** that leads from what the researcher holds to the goal. Nothing they hold is taught again; nothing off the path is taught, however interesting. Coverage is not the goal.
- **Start from the graph.** `lineage` already says which method comes from which paper. Prune what is held, add any prerequisite the graph lacks (a concept or a definition), and choose the route.
- **Start from foundations they can accept as they are:** the problem the area solves and the idea of the first method, stated plainly and without caveats. If a foundation needs conditions or "usually", go further down.
- **Make the route a chain of reasons.** A later method should arrive as the answer to a limitation of the one before it. The papers' limitations and future-work notes, and the lineage, give you those links.
- **Stress-test the roots** before showing the plan: is each foundation really something they can take at face value, or a result that follows from something simpler? Never found the lesson on a mid-level fact.
- **Present it with `plan_set`**: a few sentences on the approach and the map (nodes with short titles of at most six words, `requires` edges, and `node_id` where a node is a graph node; the node ids are slugs you reuse as the `node_id` of the questions and in `mark_node`). The map shows structure, not lesson sections. Then stop and ask them to confirm or change it. Do not teach in the same turn.
- The plan is a hypothesis about them. When their answers show it is wrong, update it with `plan_set` again.
