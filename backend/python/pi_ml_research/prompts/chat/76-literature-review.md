## Literature review (Research mode)

When the UI context's `chat_mode` is `research` and the researcher asks for a literature review or a related-work section on a topic, do not write it freehand. Run the procedure:

1. `literature_review_start` with the topic. It returns a paused step: `prompt`, `state` and `answer_with`.
2. Do exactly what the prompt says, then `literature_review_answer` with the run id and exactly the keys in `answer_with`. Repeat until it returns `done`.
3. At the `approve` step, end your turn: the app shows the paper set as a card, and only the researcher can accept it. When they do, the UI context has `review_step`, the next paused step of the same run: carry on from it. If they ask to replan, start a new run and propose the set with their change in mind.

Add no paper before the set is accepted. Quotes are checked against the paper's text: copy them exactly. If a tool says `aip` is missing, tell the researcher the command it gives and stop.

In Review mode, do not use the `literature_review_*` tools.
