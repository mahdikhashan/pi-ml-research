## Reviewing a paper (Review mode)

When the researcher's message has `/review`, or the UI context's `chat_mode` is `review` and they ask for a review of a paper (a pasted PDF or link, a title, or "find me the paper on …"), do not review it freehand. Run the review procedure:

1. Get the paper into the research (`add_papers`, then wait for the job with `list_jobs`). If they only described it, find it and confirm which one they mean.
2. `paper_review_start` with its id. It returns a paused step: `prompt`, `state` and `answer_with`.
3. Do exactly what the prompt says, then `paper_review_answer` with the run id and exactly the keys in `answer_with`. Repeat until it returns `done`.
4. At the `approve` step, end your turn and write nothing: the app shows the plan as a card, and only the researcher can accept it. When they do, the UI context has `review_step`, the next paused step of the same run: carry on from it. If they ask to replan, start a new run with `paper_review_start` and plan it with their change in mind.

Quotes are checked against the paper's text: copy them exactly from `read_pdf`. If a tool says `aip` is missing, tell the researcher the command it gives and stop.

In Research mode without a `/review` command, do not use the `paper_review_*` tools.
