# Evaluation set

A quick way to see whether a change to the writer's prompts, the models or the playbook makes drafts better or worse, before real articles are written with it.

## What it does

For each case in `cases/`, the script runs the writer's own prompt, the SEO step and then the AI editor's prompt through the model layer, with the models configured for the writing, editor and review roles. It uses the same prompt builders, rule rendering and edit code as the writing job, so a change there shows up here. No web search runs, so the result does not depend on what a search engine returns that day. The writer gets no voice examples and works from its own knowledge. The case's source snippets stand in for the cited pages the editor gets in the app.

Each case has four or five calls: the writer drafts, the SEO specialist asks for changes, the writer makes them if there are any, the editor returns its edits and code applies them, and the review-role model judges the edited article. The result is scored three ways:

- **Measurements.** Counts computed by code, the same ones the editor and the person see, of the edited article: length against the target, outside links in the body and in the sources list, links the measurements could not show to work. They are facts, not a pass rate.
- **The edit.** The verdict (approve when nothing was changed, revised, or needs_person), how many edits were applied and how many could not be, the notes for the person, the rules still missed, and the risky claims with how many were contradicted or not found.
- **Rubric.** The review-role model judges the edited article and the editing, given the same rules and brief the writer and editor had, and the source snippets as background notes. It scores from 1 to 5, each with a one-sentence reason: usefulness; accuracy (nothing demonstrably wrong or invented); whether the article delivers its title's promise; engagement (a pleasure to read, with an angle, not a digest of sources or a text assembled to satisfy rules); voice; fit to the brief; and whether the editing made the article better. It also says whether the article reads as a digest of its sources, and lists doubtful claims. The rubric has no SEO rules; the playbook is advice, so a sound departure from a rule is not marked down.

By default every case runs twice. The difference between the two runs of the same case is the spread: how much the scores move when nothing was changed.

## Cases

Six invented cases on everyday consumer topics, with three source snippets each: four in English, one in Hebrew (right to left) and one in Spanish. They name no company. Add a case by copying one of the files; the format is checked when the script loads it.

## Running it

From the repository root, with a Postgres server running and `DATABASE_URL` set. The test database works: start it as described in [CONTRIBUTING.md](../CONTRIBUTING.md#setup) and use `DATABASE_URL=postgres://scp:scp@127.0.0.1:54330/postgres`.

```
npm run eval -- --provider fake                                   # offline, no key, checks the plumbing
npm run eval -- --cases descale-kettle,es-ahorrar-agua --label baseline
npm run eval -- --label new-intro-rule --compare evals/results/<earlier file>.json
```

A real run needs `DATABASE_URL` and the provider keys. `npm run eval` loads them from `.env` at the repository root when the file exists (Node's `--env-file-if-exists`); values already set in the shell take precedence over the file. If `.env` points at the database host used inside Docker, set `DATABASE_URL` in front of the command, for example `DATABASE_URL=postgres://scp:scp@127.0.0.1:54329/postgres npm run eval -- ...`.

The script creates a scratch database named `scp_eval_...` on that server, so it never touches the app's data, and drops it at the end. Model calls are recorded there and disappear with it.

Options:

- `--cases a,b` only these cases (file names without `.json`).
- `--reps N` runs per case, default 2. With 1 run there is no spread, so no difference is judged.
- `--label name` part of the result file name.
- `--out dir` where results go, default `evals/results/` (not committed).
- `--compare file.json` prints the differences against an earlier result.
- `--rules file.json` use these rules instead of the seed playbook (`server/src/seed/seo-playbook.json`). The file can be a playbook version as returned by `GET /api/playbook/versions/:number`, an object with `rules`, or a list of rules.
- `--writing-as review` point the writing role at the review role's model for this run (cheaper, for smoke tests).
- `--provider fake` canned answers, no key and no cost.

Each run writes `<timestamp>-<label>.json` (everything, including every run's scores and reasons, and token counts per role) and a `.md` summary next to it.

## Reading the results

`--compare` gives a verdict only on the **overall** row, over the cases both results share, and only when at least five of them ran twice or more in both results. The row is **noise** when the difference is no larger than the spread between repeated runs of the same configuration (the larger spread of the two results). Only differences beyond that are marked better or worse. For length, closer to 1.00 counts as better.

The rows of single cases show the numbers and are marked **not judged**. Two runs of one case often get the same score by chance, so their spread says little about noise.

What the scores can tell you:

- Measurements and length are counted by code and are exact for the articles that were written.
- A clear, repeated drop in a rubric score after a change is worth a look at the drafts.

What they cannot tell you:

- A rubric score from a model is a rough signal, not a measurement. The same draft can get a different score on another run, and a model can share the writer's blind spots, especially when both roles use the same model.
- Six cases are a small sample. A difference on one case says little; look for the same direction across cases.
- None of this predicts search performance. That is measured on published articles, not here.
- The accuracy score rests on the judge's own knowledge and the supplied snippets. The judge can miss a wrong figure or doubt a true one.

Read a few drafts yourself before trusting a change.
