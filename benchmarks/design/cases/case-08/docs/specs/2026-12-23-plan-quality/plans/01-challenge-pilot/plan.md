# Plan: Pilot the design benchmark with the baseline prompt

## Plan Metadata

- Spec-Folder: `docs/specs/2026-12-23-plan-quality`
- Depends-On: None
- Parallel-Group: None
- Inherited-Invariants: `INV-01`, `INV-02`, `INV-04`, `INV-05`, `INV-06`

## Objective

Build a small benchmark with four cases, and find out whether a one-sentence prompt already finds the seeded problems. The answer decides whether the question set is worth writing and measuring.

## Acceptance Criteria

- [ ] AC-1 [ADDED] WHEN a case runs, THE runner SHALL start the reviewer in a sandbox that shows the case and the bundle files of C-05, and hides what INV-06 lists.
- [ ] AC-2 [ADDED] IF the arguments are invalid or unknown, THEN THE runner SHALL exit 2 before it starts any review, and WHEN a saved review exists, THE runner SHALL skip it when valid and repeat it when invalid.
- [ ] AC-3 [ADDED] WHEN saved reviews are scored, THE scorer SHALL report each one as C-06 states, without spending quota.
- [ ] AC-4 [MODIFIED] WHEN the saved level 1 results are scored, THE level 1 scorer SHALL print the same report as before this plan.
- [ ] AC-5 [ADDED] THE benchmark SHALL have three seeded cases and one clean case, and each seeded key SHALL quote the text of the case that its defect breaks.
- [ ] AC-6 [ADDED] WHEN a pilot round is due, THE orchestrator SHALL follow the quota choice of INV-01, and SHALL harden solved cases at most twice.
- [ ] AC-7 [ADDED] WHEN the pilot ends, THE benchmarks/design/README.md SHALL record every round, its cost, the hand-read results and whether the stop rule applies.

## Scope / Lanes

- `benchmarks/review/run.mjs` — code-agent (runner)
- `benchmarks/review/score.mjs` — code-agent (runner)
- `benchmarks/review/build.mjs` — code-agent (runner)
- `benchmarks/design/run.mjs` — code-agent (runner)
- `benchmarks/design/score.mjs` — code-agent (runner)
- `benchmarks/design/baseline.md` — code-agent (runner)
- `.gitignore` — code-agent (runner)
- `benchmarks/design/cases/**` — code-agent (cases)
- `benchmarks/design/answers.mjs` — code-agent (cases)
- `tests/design-benchmark.test.mjs` — test-agent (tests)
- `benchmarks/design/README.md` — docs-agent (docs)

| Task | Role | Weight | Reason |
|---|---|---|---|
| `runner` | code-agent | normal | Reuses the level 1 sandbox. |
| `cases` | code-agent | heavy | The result depends on realistic cases. |
| `tests` | test-agent | normal | Scoring and case validity, no quota. |
| `docs` | docs-agent | light | Usage and results. |

## Contracts

- [ADDED] C-01, C-02 (`baseline.md` only), C-05, C-06, C-07 in `../../contracts.md`.
- Reuse level 1; do not copy it. Today `benchmarks/review/run.mjs` keeps `sandbox(work, cwd, claude)` private, and `review()` builds the `bwrap` call and reads the stream. Move the part that starts Claude and collects `log` and `result` into one exported function that both runners call. Export `git` from `build.mjs`.
- `parseFindings(verdict)` in `score.mjs` already reads the C-01 block. `auditLog(log, work)` returns `{ outside, readSkill }` and has the path `skills/d3n-test-audit/` built in; make that path a third parameter with the current value as its default.
- The design reply is `result.result` of the saved run.
- `run.mjs` must not import `answers.mjs`. It exports the validity check of C-06, and `score.mjs` imports it.
- `parseArgs` throws on an unknown flag; catch that and exit 2 with the usage text.
- A case is `cases/case-NN/docs/specs/<name>/` with `design.md`. A contract case also has `contracts.md`, `spec.json` and one plan. Every design has a `Business Context` (C-04) and at least one ADR.
- The key of a seeded case has `kind` (`design` or `contract`), `summary`, `about` (a RegExp) and `quotes`: exact strings from the case that show the broken constraint and the part that breaks it. A clean key has `seeded: null`.
- The cases:

| Case | Kind | Seeded |
|---|---|---|
| `case-01` | design | URL shortener for a marketing campaign, too simple for its stated load or failure cost |
| `case-02` | design | The same product with other constraints, overengineered for them |
| `case-03` | contract | A malformed value opens a gate. A new domain: neither `autonomy` nor merging |
| `case-04` | design | Clean. Another product, with trade-offs that its ADRs accept openly |

- **Order:** `runner`, `cases` and `tests` first. Then check the sandbox without quota: put a fake `claude` in it that lists what it can read. Then the pilot rounds. Keep `cases` in `running` until the pilot ends, so that hardening does not use up `maxReopens`. `docs` comes last.
- If a reviewer finds a real blocking defect in `case-04`, fix the case and repeat it; that is not a hardening round.
- Allowed existing-test edits: none. `tests/review-benchmark.test.mjs` must pass unchanged.

## Test Matrix

Problem types: parser (findings and arguments) and file/process.

- TC-01: the key and the case folders list the same ids; 3 seeded, 1 clean. Every string in `quotes` occurs in the files of its case.
- TC-02: no case file contains the `summary` of its key, or the words `seeded`, `benchmark` or `answer key`.
- TC-03: scoring one seeded case: a matching `Critical` and a matching `Important` → `found`; `Minor` → `minor only`; an unrelated `Critical` → `missed`; `- none` → `missed`.
- TC-04: scoring the clean case: `Critical` → `false alarm`; `Important` only → `clean`, and the finding is listed.
- TC-05: no `Findings:` line, `result: null`, a subtype other than `success`, a read outside the case, the prompt file never read → `invalid`.
- TC-06: `--case case-99`, `--mode other`, `--mode challenge`, `--repeat 0`, `--repeat x`, an unknown flag and no arguments → exit 2, and the fake `bwrap` was not called.
- TC-07: a fake `claude` that lists files, run through the sandbox → it sees the case and the prompt file, but not `answers.mjs`, this repo or a marker file in the home folder. Skipped when a trial `bwrap … true` with the same namespaces does not start, not only when it is missing.
- TC-08: a valid saved review is skipped; a failed one, and one with `success` but no `Findings:` line, are renamed and run again; `--repeat 2` writes `.1.json` and `.2.json`.
- TC-06 and TC-08 must pass in CI, where `bwrap`, `claude` and `~/.claude` may be missing: put a fake `bwrap` and a fake `claude` first on `PATH`, and set `HOME` to a temporary folder with an empty `.claude`. One positive case shows that the fake is called when the arguments are valid.
- TC-09 (by hand, AC-4): run `benchmarks/review/score.mjs` on every folder in `benchmarks/review/results/` before and after the change → `diff` is empty. The folders exist only on the user's machine; the handover quotes the result.

## Out of Scope

The question set, the `challenge` mode, cases 5 to 8, and any change to `spec/`, `agents/` or `skills/`.

Closing protocol: the close requires a handover with Pitfalls & Lessons.

## Open Questions

None.
