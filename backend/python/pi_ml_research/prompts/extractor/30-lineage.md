## Lineage

For every method or dataset that is not `introduced`, fill `source` with where it comes from:
- `ref`: the label from the reference list provided with the paper (`R7`), when the origin is in that list.
- `citation`: the citation as the paper writes it.
- `title` and `year` of the origin paper when you can read them from the reference list.
Leave `ref_id` and `resolved` alone; the pipeline sets them.

If a list of **existing keys** in this research is provided, reuse a key whenever the method or dataset is the same thing under another name. Two papers calling the same technique by different names is the most common way a lineage graph breaks.
