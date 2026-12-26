# Plan: Baseline, halt and hook rules for full

## Plan Metadata

- Spec-Folder: `docs/specs/2026-12-25-autonomy-full`
- Depends-On: None
- Parallel-Group: None
- Inherited-Invariants: `INV-01`, `INV-02`, `INV-04`, `INV-05`, `INV-06`, `INV-07`

## Objective

Add `autonomy: "full"` and the ground that the other plans build on: a baseline that notices changes of the plans, contracts and config between two runs, a way to halt a spec, a way back for a human, and two hook rules. After this plan `"full"` is accepted, but the flow still stops for a human as with `"auto"`.

## Acceptance Criteria

- [ ] [MODIFIED] AC-1: WHEN the config sets autonomy to manual, auto or full, THE SYSTEM SHALL accept it, IF it holds any other value, THEN THE SYSTEM SHALL treat the config as invalid, and the question for a config edit SHALL name what full allows.
- [ ] [ADDED] AC-2: WHEN start runs with full and the spec has no baseline, THE SYSTEM SHALL store one in the primary checkout as C-03 states, also when start runs in a linked worktree.
- [ ] [ADDED] AC-3: WHEN start runs with full and a baseline exists, THE SYSTEM SHALL keep its startCommit, ledger and files unchanged.
- [ ] [ADDED] AC-4: IF spec.json, design.md, or a file or contract of the plan differs from the baseline, THEN start SHALL refuse with E_BASELINE_CHANGED before it validates the plan, name each change and store a halt; the same holds for a handover that says closed for a plan that is not in settled.
- [ ] [ADDED] AC-5: WHEN halt runs with full, also without a baseline, THE SYSTEM SHALL store the reason, and WHILE a halt is stored, start SHALL refuse with E_SPEC_HALTED and show the reason.
- [ ] [ADDED] AC-6: WHEN a human confirms spec approve in a terminal, THE SYSTEM SHALL accept exactly the differences that it showed, clear the halt and keep startCommit, or make a new baseline when it is missing or damaged; without a terminal it SHALL refuse with E_HUMAN_REQUIRED and change nothing.
- [ ] [MODIFIED] AC-7: WHILE autonomy is full, the hook SHALL decide publish, merge, release and deploy commands as if publish.mode were pr-only.
- [ ] [ADDED] AC-8: WHILE SWARM_UNATTENDED is 1, the hook SHALL deny every action that it would otherwise ask about.
- [ ] [ADDED] AC-9: The hook SHALL deny agents every write to .swarm/auto of any checkout, with file tools and shell commands, during a run and without one.
- [ ] [MODIFIED] AC-10: WHERE the committed spec sets no merge policy for a group, verify-merge SHALL treat full like auto.

## Scope / Lanes

- `tests/v3/autonomy-full-baseline.test.mjs` — test-agent (`tests-state`)
- `tests/v3/autonomy.test.mjs` — test-agent (`tests-state`)
- `tests/v3/autonomy-prompts.test.mjs` — test-agent (`tests-state`)
- `tests/v3/autonomy-full-hook.test.mjs` — test-agent (`tests-hook`)
- `scripts/lib/baseline.mjs` — code-agent (`state`)
- `scripts/lib/run.mjs` — code-agent (`state`)
- `scripts/lib/cmd/spec-control.mjs` — code-agent (`state`)
- `scripts/lib/cmd/start.mjs` — code-agent (`state`)
- `scripts/lib/cmd/worktree.mjs` — code-agent (`state`)
- `scripts/lib/cmd/common.mjs` — code-agent (`state`)
- `scripts/schemas/config.schema.json` — code-agent (`state`)
- `scripts/schemas/constitution.json` — code-agent (`state`)
- `scripts/swarm.mjs` — code-agent (`state`)
- `scripts/lib/config-edit.mjs` — code-agent (`hook`)
- `scripts/lib/publish.mjs` — code-agent (`hook`)
- `scripts/lib/run-hook.mjs` — code-agent (`hook`)
- `scripts/lib/guard-v3.mjs` — code-agent (`hook`)
- `scripts/lib/hook-rules.mjs` — code-agent (`hook`)
- Order: tests first (default)

## Contracts

The shared contracts are in `docs/specs/2026-12-25-autonomy-full/contracts.md`; read the ones named here. They win over this section.

- [ADDED] C-01 to C-04, C-09.
- [MODIFIED] `publishDecision()` in `scripts/lib/publish.mjs` returns null for `config?.publish?.mode === "allow"`; the check for `isFull` belongs there. The variable `AGENT_SWARM_ALLOW_PUBLISH=1`, set by a human, keeps working; only the watcher removes it (C-11).
- [MODIFIED] `decide()` in `scripts/lib/run-hook.mjs` returns `guardResult`; `SWARM_UNATTENDED` turns "ask" into "deny" at this one place. Leave `ctx.canAsk` alone.
- [MODIFIED] `STATE` in `scripts/lib/hook-rules.mjs` covers `current`, `archive` and `config.json`; add `auto`. That regex sees only this checkout: `protectedGroup()` returns null for other absolute paths, with one exception for `config.json` ("any checkout's"); `auto` needs the same exception. The check for file tools is section 1 of the guard in `guard-v3.mjs` and compares with this checkout only; it needs the same.
- [MODIFIED] In `cmd/worktree.mjs`, `mergePolicy` compares with `"auto"` only.
- The explanation for `autonomy` in `CONTROLS` (`config-edit.mjs`) keeps its present sentence and adds what `full` allows, because an existing test pins the sentence.
- Reuse `withRunLock`, `readConfig`, `loadSchemas`, `validateSpecObject`, `confirmHuman`, `resolvePrimaryWorktree`. The lock and the atomic write are not to be written anew: export `writeFileAtomicSync` from `scripts/lib/run.mjs` and change nothing else there.
- `tests/v3/autonomy-prompts.test.mjs` pins the whole list of rules; only the four new lines of C-02 are added.

## Test Matrix

Each oracle comes from `contracts.md`, not from the code. See every new test fail before the code exists.

- TC-01: each allowed value; `FULL`, `""`, `true`, `null` → invalid (AC-1)
- TC-02: first `start` with full, from the primary checkout and from a linked worktree → one baseline, in the primary checkout, with the fields of C-03 (AC-2)
- TC-03: second plan starts after a commit → same `startCommit`, same ledger (AC-3)
- TC-04: change a criterion of a plan that has not started, `deps` in `spec.json`, `design.md`, a contract, `id` in `spec.json`; delete `plan.md`; make `spec.json` invalid; write a handover with `Outcome: closed` by hand for the plan or one of its `deps` → each refused with the file named, halt stored; only `\r\n` instead of `\n` → not a change (AC-4)
- TC-05: an unreadable, truncated or schema-invalid `baseline.json` → `E_STATE_CORRUPT`, never a new baseline (AC-2)
- TC-06: halt, then `start`; halt twice keeps the first reason; halt with `"auto"` → refused; halt before the first `start` → works (AC-5)
- TC-07: `spec approve` with the right text, a wrong text, and without a terminal; it lists a changed file, a changed config and a commit outside the ledger; a file that changes while the question is open is not accepted; damaged baseline → new one after the confirmation (AC-6)
- TC-08: two processes update the baseline at once → both entries are there; a lock held for longer than 10 s (injected clock) → `E_LOCK_BUSY` (AC-3)
- TC-09: full + allow: `gh pr merge 1`, `git push origin main`, `npm publish`, `kubectl apply -f x` → not passed; `git push origin feat/x` → passed; auto + allow → passed as today; full without a run: `git clean -fdx` → deny, `git clean -n` → passed (AC-7, AC-9)
- TC-10: unattended: a config edit and a protected push → deny, with the text of the question; without the variable → ask (AC-8)
- TC-11: `Write` to `.swarm/auto/x/baseline.json`, `rm -rf .swarm/auto`, `echo x > .swarm/auto/a` from the main session and a worker → deny; from a linked worktree with an absolute and a `../` path to the primary checkout → deny (AC-9)
- TC-12: `verify-merge --apply` with full and no policy merges; with `"merge": "manual"` it still asks (AC-10)
- TC-13: several plan folders without `spec.json` → `E_PLAN_INVALID`; one → works (AC-2)

## NFR & Performance Budget

- Expected Data Scale: specs of 1 to 10 plans, repos of up to some thousand files.
- Performance Budget: no extra git process in the hook; with `"manual"` and `"auto"`, no extra git process in any command.
- Verification Layer: integration tests with real git repos in temporary folders.

## Out of Scope

- `--retry` of `spec approve` (plan 04), prompts and README (plan 06).
- Protection against an agent that works around the hook on purpose.
- Closing protocol: the close requires a handover with Pitfalls & Lessons.

## Open Questions

None.
