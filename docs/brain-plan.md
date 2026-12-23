# The brain: what people do, what we do, and what comes next

This plan guides `packages/memory/brain`, the learning parts of `packages/memory/memory-store` and the sight of models that accept text only (`packages/llm/llm-vision-bridge`). Every step names how it is measured. A step that does not beat the simpler way is dropped.

## Principles from research

| In people | Source | What it means here |
|---|---|---|
| The hippocampus stores an index, the cortex holds the content; a fragment brings back the whole | [Goode et al., 2020](https://pmc.ncbi.nlm.nih.gov/articles/PMC7486247), [Rolls, 2013](https://pmc.ncbi.nlm.nih.gov/articles/PMC3812781) | Show a short gist with its place; fetch the exact text only when it is needed |
| Gist and verbatim are two traces, and gist is cheap and robust | [Fuzzy-trace theory](https://en.wikipedia.org/wiki/Fuzzy-trace_theory) | Notes are made from the gist of a passage, not from its full text |
| What fits known schemas is taken in fast; what surprises is marked | [van Kesteren et al., 2012](https://www.mrc-cbu.cam.ac.uk/personal/rik.henson/personal/VanKesterenEtAl_12_TINS_schema_novelty_memory.pdf) | Text known from another source is linked, not learned twice; the model is asked only about what may be new |
| Recalling something strengthens it and its cues | [Karpicke and Roediger; review](https://pubmed.ncbi.nlm.nih.gov/20951630/) | The words a person used become cues of the passage that answered them, at no cost |
| Sleep keeps what was used and lets the rest fade, extracting the gist | [Tononi and Cirelli, 2014](https://pubmed.ncbi.nlm.nih.gov/24411729/), [Nere et al., 2013](https://pmc.ncbi.nlm.nih.gov/articles/PMC3786405) | Learning calls run together when a conversation rests, not after every message |
| Consolidating only what recurs costs far less | [RecMem, 2026](https://arxiv.org/pdf/2605.16045) (an AI system, its own figures) | No notes on a whole book by default; notes go where use shows a need |

## Where tokens went (2026-12-22, 332-page book)

| Part | Before | Goal |
|---|---|---|
| Notes on the book | 387,000 in, 79,000 out | at least 5 times less, same recall |
| One look into knowledge | 1,580 | at most 500 |
| What comes to mind unasked, per request | 260 | at most 120 |
| Messages that cause a preference call | 8 of 12 ordinary ones | only lasting ones, and one call for several |
| Tool definitions | 700 on every request | 0 for the lookup tool until something was studied |

## Steps

1. **Gist first.** Recall returns the sentences that answer, with the place; `read` gives the full text. Measured by whether the answer is still in what is shown.
2. **Lean notes.** Notes from gists, in larger batches. Measured by the 40 questions and by a second set written before the change.
3. **Cues from use.** The wording of a request is added to the passages its answer drew on.
4. **One reflection.** Lessons and preferences share one call when a conversation rests, and only messages that state something lasting count.
5. **No double learning.** A passage another source already holds is linked to it.
6. **Sight without a vision model.** Boxes, buttons, fields, tables, colours and pictures are found from the pixels on this computer, so a text-only model gets the structure of a screen even when no vision model is available; a photo can be described in tiles for detail.

## Results

Measured on 2026-12-22 with DeepSeek V4.1 Flash, a 332-page Python book, 70 questions and made-up sources the model cannot know.

| Step | Result |
|---|---|
| Gist first | One look costs 502 tokens instead of 1,578; the answer is in the shown gist in 90% of cases |
| Lean notes | Notes help questions in a person's own words (58 of 70 first instead of 25), but an agent that asks again in its own words reaches 54 without them. They cost about 190,000 tokens, so they are made only on request |
| Cues from use | Works across sessions, at no token cost |
| One reflection | 3 of 12 ordinary messages lead to a call instead of 8, and one call serves a whole conversation. In a deploy task the second session needed 1 step instead of 4 |
| No double learning | The same text in a second source is not shown twice |
| Sight without a vision model | Buttons 24 of 24, fields 6 of 6, icons 12 of 12, table cells 57 of 60; small print 35 of 42 labels instead of 25. A text-only model answered 4 of 4 questions about screens |
| Tiles for detail | Dropped: a single look already named 40 of 40 details, and tiles cost five times as much |
| Asking for what is not there | 24 seconds and 7 calls instead of 242 and 31, because recall says which words a source never uses |

## Meaning without a model (2026-12-23)

Words alone miss what is said in other words. A table of meanings (potion-base-8M by minishlab, MIT, 8 MB in the package) gives every word a direction; passages and lessons are compared with a request as a whole and word by word. No model runs, no tokens are used and no graphics card is needed.

| Test | Before | After |
|---|---|---|
| Right passage among the first five, 54 questions that played no part in tuning | 23 | 33 |
| Right passage first, the same 54 | 11 | 12 |
| Right passage first, 18 questions in everyday words (half of them used for tuning) | 3 | 7 |
| Lesson among the first three when the later task words it differently, 24 used while building | 5 | 23 |
| The same for 16 further lessons, judged once | 2 | 12 |
| Lesson first when only three are stored, as for a new user, those 16 | not measured | 12 |
| Wrong lessons brought up by 6 unrelated requests | 10 to 15 | 1 |
| One look into a 332-page book | 10 ms | 40 ms |

A linked passage now comes in addition to the answers. In place of one of them it had pushed 4 of 54 right answers out of the list. The larger table potion-retrieval-32M (131 MB) was tried and was not better.
