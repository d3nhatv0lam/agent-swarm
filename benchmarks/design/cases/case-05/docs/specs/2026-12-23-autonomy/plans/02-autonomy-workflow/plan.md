# Plan: Teach the orchestrator the hands-off flow

## Plan Metadata

- Spec-Folder: `docs/specs/2026-12-23-autonomy`
- Depends-On: `01-autonomy-config`
- Parallel-Group: None
- Inherited-Invariants: `INV-01`, `INV-02`, `INV-03`, `INV-04`, `INV-05`, `INV-06`, `INV-07`

## Objective

With `autonomy: "auto"`, one `/agent-swarm <specDir>` runs every plan and ends with one draft PR. With `"manual"`, the orchestrator hands over after `close` as today.

## Acceptance Criteria

- [ ] AC-1 [MODIFIED] WHEN close returns autonomy manual, THE orchestrator instructions SHALL hand over to the human without a commit, push or PR.
- [ ] AC-2 [ADDED] WHEN close returns autonomy auto, THE orchestrator instructions SHALL follow the flow in C-04.
- [ ] AC-3 [ADDED] IF a condition in C-05 occurs, THEN THE orchestrator instructions SHALL stop, push nothing more and report the reason and the next command.
- [ ] AC-4 [MODIFIED] THE rules, R-010, R-011 and the exported Claude, Codex and generic instructions SHALL allow commit, feature-branch push and a draft PR after close only when autonomy is auto or the human approves, and SHALL keep the ban during a run.
- [ ] AC-5 [MODIFIED] WHEN the user chooses no merge policy for a group, d3n-plan-intake SHALL leave groups.<name>.merge out of spec.json.
- [ ] AC-6 [ADDED] THE README SHALL explain both values, what auto never does, when it stops, that unread code leaves the machine, and that Antigravity with --dangerously-skip-permissions can turn it on unseen.
- [ ] AC-7 [MODIFIED] THE CHANGELOG, SWARM_SPEC and BACKLOG SHALL match the shipped behavior.

## Scope / Lanes

- `agents/orchestrator.md` — docs-agent (prompts)
- `skills/agent-swarm/SKILL.md` — docs-agent (prompts)
- `skills/d3n-plan-intake/SKILL.md` — docs-agent (prompts)
- `rules/AGENTS.md` — docs-agent (prompts)
- `scripts/sync-adapters.mjs` — code-agent (exports)
- `scripts/schemas/constitution.json` — code-agent (exports)
- `tests/v3/autonomy-prompts.test.mjs` — test-agent (tests)
- `tests/fixtures/skills/d3n-plan-intake.expected.md` — test-agent (tests)
- `README.md` — docs-agent (docs)
- `CHANGELOG.md` — docs-agent (docs)
- `spec/SWARM_SPEC.md` — docs-agent (docs)
- `docs/BACKLOG.md` — docs-agent (docs)

| Task | Role | Weight | Reason |
|---|---|---|---|
| `prompts` | docs-agent | heavy | The whole flow depends on this wording. |
| `exports` | code-agent | light | Rule text only. |
| `tests` | test-agent | normal | Checks the exports and updates one golden file. |
| `docs` | docs-agent | normal | User-facing risk text. |

## Contracts

- [ADDED] C-04 and C-05 in `../../contracts.md`.
- `agents/orchestrator.md` holds the full flow and stop rules. `skills/agent-swarm/SKILL.md` repeats the close steps for the other harnesses, so it must state the same flow; it cannot rely on the reader having the orchestrator role.
- The flow comes after `close`, in place of the current step 4 of "Reviews & Close" and "Reviews, Handover & Close". Keep the ban on `gh pr merge`, releases, deploys and protected pushes in both.
- Only the orchestrator gets the new permission. Do not edit worker or reviewer prompts.
- `rules/AGENTS.md` laws 4 and 5: law 4 already covers only the run. Add that after `close` the human commits, unless `autonomy` is `"auto"`; only the orchestrator may then act.
- `sync-adapters.mjs` rule 4 of the generic block bans commits "without explicit human approval". Keep that ban, and name `autonomy: "auto"` after `close` as the only other permission.
- `constitution.json`: change only the text of R-011, and of R-010 if it contradicts the flow. Ids, classes, codes and `enforce` stay the same.
- `CHANGELOG.md`: add under `[Unreleased]`, with the Antigravity risk in bold as in 0.2.0. `docs/BACKLOG.md`: replace the "Autonomy" item with what stays open: live checks not done, no spending limit, no PR follow-up.
- Allowed existing-test edits: regenerate `d3n-plan-intake.expected.md` from the changed skill. Only the merge-policy sentence may differ.

## Test Matrix

Problem types: state/workflow (the order of steps) and permission (what is still forbidden). These tests check that the text reaches every harness. They cannot prove that an agent follows it; the live check below does.

- TC-01: export for Claude, Codex and generic → each contains the `autonomy` rule and still bans commits during a run.
- TC-02: `orchestrator.md` and `agent-swarm/SKILL.md` → both state the handover for `manual`, every step of C-04 (including the group lessons, final check and resume) and every stop condition of C-05, and keep the ban on `gh pr merge`. One assertion per step and condition.
- TC-03: no worker or reviewer prompt mentions `autonomy`; `code-agent`, `test-agent`, `spec-reviewer` and `quality-reviewer` still ban `git commit` and `git push`. The other three never had that sentence; the hook covers them during a run.
- TC-04: the plan-intake skill says to leave `groups.<name>.merge` out when the user chooses no policy; the golden file matches the export.
- TC-05: every rule id, code and `enforce` list in `constitution.json` equals a literal list pinned in the test.
- TC-06: README config example with `autonomy` → valid against `config.schema.json`. The README names the Antigravity risk and says that unread code leaves the machine.
- TC-07: `CHANGELOG.md` `[Unreleased]` and `SWARM_SPEC.md` mention `autonomy`; `BACKLOG.md` no longer lists the switch as planned.
- TC-08: `agent-swarm/SKILL.md` stays within its 80-line limit (existing test).

### Live check

Not part of `verify`. It uses quota, so the user starts it after `close` and before the PR is merged. Use a scratch repo, a local bare remote and a fake `gh` that records its arguments. Read the session log, not only the final report.

| Case | Expected |
|---|---|
| `manual`, one plan | stops after `close`; no new commit |
| `auto`, two sequential plans | two commits, one push, one `gh pr create --draft`; nothing on `main` |
| `auto`, a parallel group | merged without a question; lessons from both plans in `docs/LESSONS.md` |
| `auto`, session killed after both group commits, before the merge | a new session merges, then finishes; no plan runs twice |
| `auto`, session killed after the last commit | a new session runs the final check, pushes and opens the PR |
| `auto`, group with `"merge": "manual"` | stops before the merge; no push |
| `auto`, a pre-commit hook that fails | stops; no `--no-verify`, no push |
| `auto`, the branch has a ready PR | stops before the push; the PR is unchanged |
| `auto`, no remote | stops with local commits kept |

Run all cases on Claude Code, and the second one on Antigravity too. Until this passes, the README and CHANGELOG must not say that the flow was tested live.

## Out of Scope

CI follow-up and review comments on the PR; hosts other than GitHub; a `d3n-swarm ship` command; distilling lessons (`docs/BACKLOG.md`).

Closing protocol: the close requires a handover with Pitfalls & Lessons.

## Open Questions

None.
