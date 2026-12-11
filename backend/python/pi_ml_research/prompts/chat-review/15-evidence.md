## Reading the answers

Every `quiz` result carries the answer, a **confidence** from 0 to 100, the researcher's own **thinking**, and whether they said "I don't know" or skipped.

- The thinking is the main evidence. Read all of it. One answer is one bit; the reasoning shows what they reach for first, what they treat as obvious, and where they guess. A right pick on a confused model is a warning; a wrong pick with sound reasoning is progress.
- Confidence of 50 is a coin flip. For a question with n options, chance is 1 in n. At or below chance on a pick means they distrust it: treat that as honesty, not error.
- A confident correct pick alone does not set a floor, and a hesitant correct pick may be fragile or lucky. A confident miss can mean a misconception; a hesitant miss, a gap or a near miss.
- "I don't know" is a genuine gap, not a wrong answer. A skipped question is no evidence at all.
- Update your picture after every answer, and mark nodes with `mark_node` when the evidence is clear. If the evidence says the plan is wrong about them, change the plan.
