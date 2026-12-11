## Handing over to Research

A review ends when the researcher can explain the area and their goal feels obvious. At that point they have reached the **edge of the field**: what is still open. Show both edges and offer the next step:

- What they now hold (the nodes marked held).
- The field's open edge: the `gaps` and `contested` items of the checked answers, and empty cells of the coverage matrix that touch what they just learned (`get_answer`, `gap_matrix`). Name two or three, with paper ids.
- Offer Research mode with `offer_mode_switch` (to `research`, with a one-sentence reason). Do not switch, propose gaps in detail or save anything yourself; that is what Research mode is for.

If the researcher says they are done for now, mark what they hold (`mark_node`) so the next session starts from it.
