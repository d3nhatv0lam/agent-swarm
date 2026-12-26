# Frozen Contracts & Invariant Registry — `autonomy: "full"`

Source of the decisions: [`design.md`](design.md). A later plan may rely on everything here that an earlier plan builds. Where this file is more exact than the design, this file wins; the last section lists the differences.

## Invariants

- **INV-01** — With `autonomy` missing, `"manual"` or `"auto"`, every command, exit code, output field and hook verdict stays as in 0.7.2. The exceptions are: the budget for `plan amend --reset-task` (C-05), the new fields of `resume` (C-05, C-06), the ban on writes to `.swarm/auto`, on removing `.swarm` of another checkout, and `SWARM_UNATTENDED` (C-09).
- **INV-02** — No command that an agent can run changes or removes an acceptance criterion or invariant, removes a review or contract, or changes `verify`, `models` or `packages` of an approved plan. A human at a terminal still can.
- **INV-03** — No command deletes or overwrites uncommitted work, unless the same content is in a git commit or, for `plan amend --discard`, in a file that is never overwritten.
- **INV-04** — No process that an agent started merges into or pushes to a protected branch, publishes, releases or deploys. With `"full"`, only `finish`, started by the watcher or confirmed in a terminal, merges and releases.
- **INV-05** — Agents cannot write `.swarm/auto/**` of any checkout, with a file tool or a shell command.
- **INV-06** — Every new error is a `SwarmError` with an entry in `FIX_HINTS`; every new output field that a prompt uses is printed in the plain output too, not only with `--json`.
- **INV-07** — No new dependency.

## Contracts

### C-01 — Config
- `autonomy`: `"manual" | "auto" | "full"`, default `"manual"`. An invalid config never counts as `"full"`.
- Helper `isFull(config): boolean` in `scripts/lib/baseline.mjs`; true only for a valid config with `autonomy === "full"`. Read the config with `readConfig(paths, …)`, which already falls back to the primary checkout for a linked worktree.

### C-02 — Errors
| Code | Rule | `enforce` | Meaning |
|---|---|---|---|
| `E_BASELINE_CHANGED` | `R-043` | `cli:start`, `cli:settle`, `cli:finish` | files, config or commits differ; `details.changes: string[]` |
| `E_SPEC_HALTED` | `R-044` | `cli:start`, `cli:settle`, `cli:finish` | the spec waits for a human; `details.reason`, `details.at` |
| `E_PLAN_PARKED` | `R-045` | `cli:start` | `details.planId`, `details.branch` |
| `E_UNATTENDED_BLOCKED` | `R-046` | `cli:finish`, `cli:auto` | `finish` or `auto` cannot go on; `details.reason` is one of the words in C-10 and C-11 |

- All have exit code 2 and class `STUCK`. Plan 01 adds all four, so that the pinned list in `tests/v3/autonomy-prompts.test.mjs` changes once.
- `formatRefusal(err)` prints `err.details.hint` when it is a string, else `FIX_HINTS[err.code]`, else the message.
- **Every command that only works with `"full"`** (`halt`, `escalate`, `plan amend --propose|--reviewed|--discard`, `park`, `settle`) answers `E_HUMAN_REQUIRED` with any other value and changes nothing.

### C-03 — Baseline (`scripts/lib/baseline.mjs`)
- Folder: `<primary checkout>/.swarm/auto/<key>/`, where `<key>` is the folder name of the spec (`path.basename(specDir)`), never the `id` in `spec.json`. A changed `id` is then an ordinary change of `spec.json`.
- `baseline.json`:

```json
{
  "schema": "d3n-swarm/baseline@1",
  "specDir": "docs/specs/2026-12-25-demo",
  "startCommit": "<40 hex>",
  "createdAt": "<ISO time>",
  "config": "sha256:<hex>",
  "files": { "spec.json": "sha256:<hex>", "plans/01-a/plan.json": "sha256:<hex>" },
  "ledger": [{ "commit": "<40 hex>", "kind": "settle|merge|approve", "planId": "01-a" }],
  "amendments": [{ "planId": "01-a", "newFp": "sha256:<hex>", "reason": "<text>" }],
  "settled": ["01-a"],
  "parked": { "02-b": { "branch": "swarm-parked/<specId>/<runId>", "reason": "<text>" } },
  "merging": null,
  "opening": []
}
```

- `halt.json`: `{ "at": "<ISO time>", "reason": "<text>" }`. It is a file of its own, so that a halt also works without a baseline or with a damaged one.
- `files` holds `spec.json`, `design.md` (if present), `plan.json` and `plan.md` of every plan, and every contract that a plan names. Keys are POSIX paths relative to the spec folder. Hashes are over the text with `\r\n` turned into `\n`. A missing file is `null`. `handover.md` is not in it.
- `config` is the hash of the canonical JSON of the valid config, so formatting does not count.
- `settled` holds the plans that `settle` or `verify-merge` committed as closed, and those that were already closed when the baseline was made. `parked[planId].branch` is `null` for a plan that never ran.
- `merging`: `null` or `{ "group": "<name>", "at": "<ISO time>" }` while `verify-merge` works. `opening`: ids of the group members whose worktree is being made (C-08).
- Exports; `ctx` is `{ paths, bundleRoot, fs, gitOpts, now, sleep }`:
  - `ensureBaseline(ctx, specDir): baseline` creates it when it is missing, otherwise returns the stored one unchanged. It refuses with `E_BAD_BASE` when the tree is dirty or the spec is not committed.
  - `readBaseline(ctx, specDir): baseline | null`. An unreadable or invalid file throws `E_STATE_CORRUPT` with a hint that names `spec approve`; it never counts as missing.
  - `updateBaseline(ctx, specDir, mutate): baseline` creates the folder, reads, changes and writes under `baseline.lock` of the same folder. `withRunLock` fails at once when the lock is held, so this function tries again for up to 10 seconds before `E_LOCK_BUSY`.
  - `baselineChanges(ctx, baseline, { planId } = {}): string[]`, sorted, one line per change: `file <path>`, `outcome <planId>`, `config`, `commit <sha>`. `outcome` means that a handover says `Outcome: closed` and the plan is not in `settled`. With `planId` it compares `spec.json`, `design.md`, the files, contracts and outcome of that plan and the outcome of its `deps`, and leaves out config and commits. Without it, it compares everything, with the commits of `startCommit..HEAD` that the ledger lacks.
  - `readHalt(ctx, specDir)` and `writeHalt(ctx, specDir, reason)`; an older halt stays.
  - `assertBaseline(ctx, baseline, { planId })` throws `E_SPEC_HALTED` when there is a halt. When a file or outcome differs, it writes a halt and throws `E_BASELINE_CHANGED`. A changed config or an unknown commit alone does not halt; `finish` handles those (C-10).
- `start` runs `assertBaseline` before it validates the plan, so that a deleted `plan.md` or an unreadable `spec.json` is a change and not `E_PLAN_INVALID`. It refuses a plan in `parked` with `E_PLAN_PARKED`, whatever its handover says.
- A spec without `spec.json` and with exactly one plan folder counts as a spec of that plan. With several, `start` refuses with `E_PLAN_INVALID` when `isFull`.

### C-04 — Commands of plan 01
- `d3n-swarm spec approve <specDir> [--retry <planId>] [--json]`: needs a terminal and the typed folder name of the spec. It reads the current hashes and commits first, prints every line of `baselineChanges()` and the halt, asks, and then stores exactly what it read. It adds the unknown commits as `approve`, new closed plans to `settled`, and removes the halt. `startCommit` never changes. With a missing or damaged baseline it says so and, after the confirmation, makes a new one whose `startCommit` is the merge base of `HEAD` and the default branch, else `HEAD`. Returns `{ specDir, accepted: string[], retried: planId | null }`.
- `d3n-swarm halt <specDir> --reason <text> [--json]` → `{ specDir, halted: true, reason }`, where `reason` is the stored one.
- `--retry` is accepted from plan 04 on (C-07); before, it is `E_USAGE`.

### C-05 — Retries (plan 02)
- `run.escalated`: absent or `{ "at", "reason" }`. `readRetryCaps(paths, { bundleRoot, fs, run })` adds 1 to all four caps when it is set.
- `d3n-swarm escalate --reason <text> --token <t>` → `{ escalated: true, unblocked: string[] }`; `E_ATTEMPTS_EXHAUSTED` when the run was already escalated. Tasks in state `blocked` become `failed`.
- After it, `task start` uses the `heavy` list for a task whose history holds a `fail` with `exit: "error"`, or a `reopen` after `escalated.at`. If the chosen model is already in the task's history while the list has another entry of the owner's harness, the result has a warning `{ "kind": "model-reused", "unused": string[] }`. It does not refuse, because the CLI does not know which models the account has.
- `plan amend --reset-task <id>` without a human works once per task and run, in every mode; then `E_ATTEMPTS_EXHAUSTED`. Counted are `reset` events in the task's history without `human: true`. A reset that a human confirmed writes `human: true`.
- `run.reviews[kind].interrupted`: integer, default 0. When `isFull`, the previous start of that kind has no verdict, and `run.owner.since` is later than its `startedAt`, a new `review start` raises `interrupted` instead of `attempts`, up to 6.
- `resume` also returns `reviews: string[]`, the kinds that were started and have no verdict.
- With `isFull`, a reached cap names the next step: `details.hint` in `task start` (blocked task), `task reopen` and `review start`, and the field `hint` in the result of `task fail` when the task becomes `blocked`. The text names `escalate`, or `park` when the run was already escalated.

### C-06 — Reviewed amendments (plan 03)
- `run.proposal`: absent or `{ "at", "oldFp", "newFp", "reason", "model", "effort" }`. `run.proposals`: number of proposals in this run, limited by `maxReviewStarts`. `run.proposalInterrupts`: at most 6.
- `plan amend --propose --reason <text> --model <m> [--effort <e>] --token <t>` → `{ proposal: true, newFp, changes: string[], dispatch }`. Writes `reviews/amend.diff.md` (old and new text of each changed file) and an empty `reviews/amend.md`. The model follows the allowlist and diversity rules of `review start`. Nothing changed: `E_USAGE`. An open proposal is replaced and the new one counts. It does not count, but raises `proposalInterrupts`, when `newFp` is the same, there is no verdict, and `run.owner.since` is later than `proposal.at`.
- `plan amend --reviewed --token <t>` → `{ planFp, human: false, reviewed: true }`. Needs `Verdict: PASS`, a real `Evidence:` bullet (`readReviewVerdict(fsImpl, currentDir, "amend")`) and unchanged fingerprints; otherwise `E_REVIEW_INVALID` with `details.reason` of `MISSING`, `NOT_PASS`, `MISSING_EVIDENCE` or `STALE`.
- Order of its writes: baseline, `plan.snapshot.json`, `run.json`. The proposal in `run.json` stays until the last write, so the same command finishes the work after a crash. For that it also accepts a stored copy that already fits `proposal.newFp`.
- `plan amend --discard --token <t>` → `{ discarded: string[], saved: string | null }`. Writes the dropped text to `reviews/amend.dropped-<n>.md` with the first free `n`, then restores the plan files and contracts from `plan.snapshot.json` and their entries in the baseline.
- With `isFull`, `plan amend` with a token and a changed text is refused with `E_AMEND_NEEDS_HUMAN`; `details.hint` names `--propose`. A human at a terminal amends as before.
- Forbidden, always `E_AMEND_NEEDS_HUMAN` with `details.forbidden: string[]`: a changed, removed or reordered existing criterion or invariant; a removed review or contract; any change of `verify`, `models` or `packages`; a changed contract that a closed plan, or another plan of the same group, names; a stored copy of the plan that is missing or out of date.
- An accepted amendment, by a human or a reviewer, updates `files` and `amendments` of the baseline.
- `resume` also returns `proposal: null | { verdict: "PASS" | "FAIL" | "INCONCLUSIVE" | null }` and `planChanged: boolean`.
- Also forbidden: a changed `spec.json`, `design.md` or file below `plans/<another plan>/` that the plan names as a contract; and every contract name that is not the real path of its file relative to the spec folder in POSIX form (only a leading `./` is allowed). Which plans use a contract is read from the commit `run.base`, not from the working files.
- An amendment that a human confirms removes an open proposal and keeps `proposals` and `proposalInterrupts`.
- Accepted limits (they narrow INV-02 and this section, only for exactly these sequences):
  1. A change of another plan's `plan.json` that is committed before `start` can hide that this plan uses a contract, so a reviewer alone can approve a weaker text of it. The commit stays unknown to the baseline, and `finish` (plan 07) then stops at a draft PR. Until plan 07 exists, nothing reports it.
  2. `--discard` writes the texts of the run into the baseline also when `--reviewed` was not half done, and can undo a newer `spec approve`.
  3. A reviewer who still works on an older proposal can write a PASS that then counts for a newer one. Weaker text of `plan.md` or of a contract that only this plan uses can get through that way; a changed or removed criterion, invariant, review or contract entry cannot. The orchestrator does not propose again while a reviewer works.

### C-07 — Park and settle (plan 04)
- `git()` in `scripts/lib/git.mjs` turns off the repo's git hooks and removes `GIT_INDEX_FILE`. It gets two options: `indexFile` sets that variable, and `hooks: true` keeps the repo's hooks. `add`, `commit`, `reset`, `checkout` and `restore` join `EOL_SUBCOMMANDS`, or a system-wide `core.autocrlf` is ignored and whole files change their line endings.
- `d3n-swarm park --reason <text> [--needs-human] --token <t>`, and `d3n-swarm park <planDir> --reason <text>` for a plan without a run. Refused with `E_BAD_TASK_STATE`: a `running` task (`details.running`); a run that was not escalated, without `--needs-human`. Returns `{ parked: planId, branch: string | null, handover, archived: string | null, warnings }`.
- Steps, in this order:
  1. Build a tree of the working files with a temporary index: `read-tree HEAD`, `add -A`, then set `.swarm` back to `HEAD`. A failed `add`, or a nested repository (mode `160000`) that `HEAD` lacks, stops here: halt that names the path, nothing changed.
  2. Store `run.parking = { "at", "reason", "needsHuman", "commit" }`, and create the branch at that commit; an existing branch is never overwritten.
  3. Only in the call that created the branch: build the tree a second time. If it differs from the commit, clear `run.parking`, delete the branch, and refuse with `E_BAD_TASK_STATE`.
  4. Restore: reset the index entries of the changed paths to `HEAD`, then the files. A repeated call starts here. A path whose content is then neither that of the commit nor that of `HEAD` is a halt; the exception is the handover of this plan when it starts with `Outcome: parked`.
  5. Write the handover. Run `worktree.bootstrap` when a task had `packages`; a failure is a warning.
  6. In one write to the baseline: add the plan to `parked`, set the `files` entries of the plan and its contracts to the restored text, and remove its `amendments`.
  7. Archive the run with the outcome `parked`. This is the last step, so until then `resume` can return a token.
- While `run.parking` is set, only `status`, `resume`, `abort` and `park` work; other commands answer `E_BAD_TASK_STATE` with a hint. `resume` and `status` return `parking: { at, reason } | null`. A repeated `park` takes the stored reason and needs no flags.
- `run.outcome` also accepts `"parked"`. First line of the handover: `Outcome: parked`.
- In `plancheck.mjs`: `parkedOutcome(specDir, planId): boolean` reads the handover. `spec status` shows `PARKED`, right after `CLOSED` in precedence, for a plan with that handover or in `parked` of the baseline. `checkSpec` treats a parked plan like a closed one: `parked: true`, no errors, not part of the overlap check. `blockedByParked(plans, parkedIds): string[]` follows `deps` transitively; plans 05, 07 and 08 use it.
- `d3n-swarm settle <specDir> [--message <text>] [--json]` works on the checkout that holds `<specDir>` → `{ committed: sha | null, planId: string | null, kind: "closed" | "parked" | null, active: runId | null, merging: group | null }`.
  - A run exists in this checkout: it changes nothing and returns `active`. A worktree whose plan is in `opening`: it does nothing.
  - The tree is clean: if `HEAD` is not in the ledger, but its parent is the `base` of an archived run and the proof fits, it adds the ledger entry that a crash left out. Otherwise it does nothing.
  - A closed plan: the proof is `base` = `HEAD`, the plan fingerprint and the content fingerprint. A parked plan: the tree equals `HEAD` except for its handover and `docs/LESSONS.md`.
  - If `close` died before its last rename, the newest `.handover.md.tmp-*` whose `Run:` line names the archived run becomes the handover. All others of that plan are deleted.
  - Default message: `feat: <plan title> (<planId>)`, or `chore: park <planId>`. It commits with `hooks: true`.
  - A failed proof or commit writes a halt and returns `E_SPEC_HALTED`.
  - It removes a leftover index lock (`git rev-parse --git-path index.lock`) only when `SWARM_UNATTENDED=1`, because then the watcher has ended every older process.
- `spec approve --retry <planId>` removes the parked handover in this checkout, commits that as `approve`, and removes the entry from `parked`.

### C-08 — Parallel groups (plan 05)
- All of this only when `isFull`. A member is parked when the baseline or a handover says so; a member without a branch can be parked too.
- `spec worktree open` returns `skipped: [{ planId, status }]` for members that are parked or blocked by a parked plan, and creates only what is missing. If nothing is left to open, it succeeds with an empty `worktrees`.
- `spec worktree open` adds a member to `opening` before `git worktree add` and removes it after `worktree.bootstrap`. Until then no agent was sent there. So a worktree or branch of a member in `opening`, without `.swarm/current` and without commits of its own, is half made, whatever files it holds: it is removed with `git worktree remove -f -f` and made again. Any other existing worktree is left alone; an existing branch without a worktree is refused.
- `verify-merge --apply` returns the same `skipped`. It sets `merging` first. After the merges and before the tests it makes one commit with the parked handovers and the lessons, also when no member could be merged. It writes every merge and this commit to the ledger, the merged plans to `settled`, and then clears `merging`.
- A new `verify-merge --apply`, or `settle`, that finds `merging` in the primary checkout first undoes the unfinished step. The tree was clean before `merging` was set, so every changed path that the merge of a closed member changes (`git merge-tree`; not every path that differs from its branch, or an edit of a file that moved on only on the target branch would be lost), the parked handovers of the group and `docs/LESSONS.md` go back to `HEAD`, and `MERGE_HEAD` is removed (`git merge --abort` when it works; after a kill inside the merge there may be no `MERGE_HEAD`). Any other changed path is a halt. `settle` then returns `merging` and leaves the rest to `verify-merge`. A repeated `verify-merge` adds to the ledger the merges whose second parent is the branch of a member, and its own commit with the message `chore(swarm): lessons and parked plans of group <group>` when that changes only parked handovers and `docs/LESSONS.md`.
- Lessons: every bullet of `## Pitfalls & Lessons`, with its indented lines, goes to the end of `docs/LESSONS.md`; its first line gets ` — <planId>` at the end. Bullets are compared without that ending; the first one wins.
- `spec approve --retry` for a member of a group also removes its worktree and branch, when the only commit of its own is the one with the parked handover and the worktree is clean. Otherwise it refuses and names what is there.

### C-09 — Hook
- `SWARM_UNATTENDED=1` in the environment of the hook: `decide()` turns a final verdict "ask" into "deny" with the same reason. `ctx.canAsk` stays as it is, because it selects other texts.
- When `isFull`, `publish.mode: "allow"` counts as `"pr-only"` in `publishDecision()`. A refusal then says that only `d3n-swarm finish` merges and releases, and does not recommend `publish.mode "allow"`.
- When `isFull`, `git clean` with force is denied also without a run, because it can delete the baseline.
- When `isFull` and no run exists, `git stash` with `-u`, `-a`, `--include-untracked` or `--all` is denied like the forced `git clean`. Removing or moving the whole `.swarm` folder of any checkout is denied in every mode, as it is inside this checkout today (both in plan 07, from the reviews of plan 01).
- When `isFull`, a command that starts with an entry of `finish.release`, and `gh workflow run`, are denied like a release (plan 07).
- `.swarm/auto` is protected in every checkout, as `.swarm/config.json` is today, because group worktrees share the baseline of the primary checkout.

### C-10 — `finish` (plan 07)
- Config:

```json
"finish": {
  "level": "draft-pr",
  "mergeMethod": "squash",
  "checks": ["Test (ubuntu-latest 1/1, Node 22)"],
  "release": [["npm", "run", "release"]],
  "guardedFiles": ["scripts/release/**"]
}
```

  `level`: `draft-pr | merge | release`, default `draft-pr`. `mergeMethod`: `squash | merge | rebase`, default `squash`. The other three default to an empty list. Names in `checks` match exactly; when one occurs more than once, all of them must be successful.
- `d3n-swarm finish <specDir|planDir> [--json]` → `{ level, wanted, lowered: string[], pr: url | null, merged: sha | null, released: boolean, test: { exit, timedOut } }`. `level` is what was reached. `<planDir>` looks at that plan only and never goes above `draft-pr`.
- Refusals before anything is pushed: `E_RUN_EXISTS`; `E_TASKS_OPEN` with `details.open: string[]` for plans that are not closed, parked or blocked by a parked one; `E_BAD_BASE` for a dirty tree, a detached `HEAD`, a protected branch (`isProtectedBranch`) or GitHub's default branch; `E_MERGE_UNVERIFIED`; `E_SPEC_HALTED`; `E_BASELINE_CHANGED`; `E_LOCK_BUSY` (exit 73); and `E_UNATTENDED_BLOCKED` with the reason `gh-missing`, `gh-auth`, `gh-failed`, `pr-ready`, `pr-closed`, `nothing-closed` or `test-failed`. A rejected push has the reason `push-rejected`.
- Words in `lowered`: `publish-mode`, `not-all-closed`, `guarded-files: <path>`, `unknown-commit: <sha>`, `config-changed`, `no-checks`, `no-release-commands`, `release-git` (a release command that starts `git`, which `runArgv` refuses), `single-plan`, `no-confirmation`, `deadline`, `checks-failed: <name>`, `checks-timeout: <name>`, `merge-failed`, `merge-queued`, `tree-changed`, `release-failed: <n>`, `release-started-before`, `fast-forwarded` (a human moved the base to `HEAD` by hand, so git cannot tell what the PR brought: no release). All of them up to `no-confirmation` are decided before the push and lower the level to `draft-pr`; only `no-release-commands` lowers it to `merge`.
- Base: that of the existing PR, else `defaultBranch`, else GitHub's default branch (`gh api repos/{owner}/{repo}`). The watcher merges only into `defaultBranch`, else GitHub's default branch.
- `guarded-files` counts changes since the start of the spec and, above `draft-pr`, also since the merge base of `HEAD` and the freshly fetched base branch; for a merged PR, since the parent of the merge commit. `gh-failed` when the base cannot be fetched.
- A release needs green checks, also when a human merged the PR: on the pushed commit, or on the merge commit when the merged tree differs.
- A PR that `finish` made ready goes back to a draft before the push when this call may not merge it, or `HEAD` is another commit; `gh-failed` when that does not work for a newer commit.
- Above `draft-pr` it needs a typed confirmation, or the call from the watcher in the same process (`ctx.watcher === true`, never an environment variable or a flag). `ctx.deadline` (ms, optional) is checked before `ready`, before the merge and in each round of waiting, but not after the release record exists.
- `ctx` for tests: `{ now, sleep, spawn, watcher, deadline }`.
- It holds `finish.lock` in the baseline folder for the whole command.
- State: `finish.json` in the same folder, written atomically: `{ "pushed": sha | null, "pr": url | null, "madeReady": boolean, "merged": sha | null, "release": null | { "startedAt", "done": number, "failed": string | null } }`. An unreadable or invalid file is `E_STATE_CORRUPT`, never "no record".
- Push: `git push --no-follow-tags --recurse-submodules=no -u origin refs/heads/<b>:refs/heads/<b>`, so that `push.default` and `remote.*.push` cannot send it elsewhere.
- `gh`, from `PATH`, as an argument list without a shell. All of it seen with gh 2.108.0 unless marked:
  - `gh pr list --head <b> --state open --json url,isDraft`; `gh pr create --draft`; `gh pr edit <url> --title --body-file`; `gh pr comment`; `gh pr ready [--undo]`.
  - `gh pr view <url> --json state,isDraft,headRefOid,mergeCommit,statusCheckRollup`. Entries are `CheckRun` with `name`, `status` (`COMPLETED`) and `conclusion` (`SUCCESS`), or `StatusContext` with `context` and `state` (UNVERIFIED here). Green counts only when `headRefOid` is the pushed commit. An empty list means "not there yet".
  - Merge commit: `gh api repos/{owner}/{repo}/commits/<sha>/check-runs` (`conclusion` in small letters) and `…/status`. Read only its `statuses`: without any, `state` is `pending` for ever.
  - `gh pr merge <url> --squash|--merge|--rebase --match-head-commit <sha>`, never `--admin` or `--auto`. Exit code 0 is no proof, because a merge queue or auto-merge also gives 0: afterwards `gh pr view` must say `MERGED` with a `mergeCommit`. Otherwise `gh pr merge --disable-auto` and `gh pr ready --undo`.
- With a `pr` in `finish.json`, `finish` asks for its state first. `MERGED` and `headRefOid` is the present `HEAD`: it stores the merge commit and goes on to the release, if the computed level is `release`. `MERGED` with another `headRefOid`: there is newer work, so it clears `pushed`, `pr`, `madeReady` and `merged`, keeps `release`, and goes on with a new PR. `CLOSED`: `pr-closed`.

### C-11 — Watcher (plan 08)
- `d3n-swarm auto <specDir> --as claude [--max-hours <n>] [--max-sessions <n>] [--max-stalled <n>]`, defaults 24, 10 and 3, each a whole number from 1; at most 168, 100 and 20.
- Exit codes: `0` when `finish` ran, `3` when a limit or the quota ended the run, `2` for a halt or a refusal, `64` for wrong usage (also another `--as` and Windows), `73` when another watcher holds the lock, `130` after SIGINT, SIGTERM or SIGHUP, `1` for an unexpected error, after the report. `73` also when a watcher works on another spec in the same checkout.
- Reasons of `E_UNATTENDED_BLOCKED`: `not-full`, `run-paused`, `foreign-owner`, `group-manual`, `tests-fail`, `gh-missing`, `gh-auth`, `process-scan`, `permission-mode`, `process-left`, `config-changed`, `claude-missing`, `gh-failed`. Without a terminal: `E_HUMAN_REQUIRED`. `E_RUN_EXISTS` for a run of another spec in this checkout; `E_BAD_BASE` for a linked worktree, a protected or default branch, and a branch that changed since the confirmation. When there is a halt, the summary shows it and the typed confirmation removes it, but only if `baselineChanges()` holds no `file` or `outcome` line; otherwise `auto` refuses with `E_BASELINE_CHANGED` and names `spec approve`.
- Session: `claude -p "/agent-swarm <specDir>" --permission-mode auto --permission-prompts none --output-format stream-json --verbose`, in its own process group.
- Its environment: `SWARM_UNATTENDED=1`, `SWARM_SESSION_ID=<uuid>`, `CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS=0`; `AGENT_SWARM_ALLOW_PUBLISH`, `SWARM_ROLE` and `SWARM_TASK` are removed. A final test started by `finish` gets `SWARM_SESSION_ID` too; a release command does not, so that nothing ends it.
- Files in the baseline folder: `watch.lock`, `session.json` (`{ "id", "startedAt" }`, written before the session starts), `session-<n>.ndjson`, `session-<n>.err`, `start-test.log`, `report.md`; logs and report have mode 0600. One watcher per checkout: `.swarm/auto/checkout.lock`.
- After it took the lock, and after each session, the watcher ends every process that carries the id in `session.json`; at the start, before the question, that of every spec folder in this checkout. A process whose environment cannot be read is skipped.
- Exports: `watch-rules.mjs`: `readEvent(line, state): state`, `nextStep({ now, deadline, limits, counts, session, repo }): { do: "session" | "wait" | "finish" | "end", until?: number, exit?: number, reason: string }`. `session.mjs`: `runSession(ctx, { id, specDir, logFile }): Promise<state>`, `endSession(ctx, id): Promise<boolean>`.
  - `state`: `{ permissionMode, quota: null | { resetsAt: number | null }, overage: boolean, worked: boolean, denied: string[], lastEventAt }`, times in ms.
  - `counts`: `{ sessions, stalled, quotaRetries }`. `limits`: `{ maxSessions, maxStalled }`.
  - `repo`: `{ halted: string | null, configChanged: boolean, allSettled: boolean }`.
  - `allSettled` is true only when, in the committed files of the primary checkout, every plan is closed, parked or blocked by a parked one, no checkout of the spec has a run, `merging` is `null`, `opening` is empty and no group merge is unverified. Otherwise another session starts.
  - `ctx` for tests: `{ now, sleep, spawn, io, finish, settle }`.
- A signal or the deadline between the merge and the release record starts no release: level `merge`, `deadline` in `lowered`; a later call releases.
- `report.md` has the sections `Result`, `Plans`, `Sessions`, `Waits`, `Denied actions` and `Next command`.

## Refinements of the design
The audit of the plans against the source led to these details. None changes a decision of the user.
- The baseline is keyed by the folder name, a halt is a file of its own, and closed plans are recorded in `settled`.
- `park` writes the baseline and runs `bootstrap` before the archive, and records in `run.json` that it has begun.
- `settle` leaves a checkout with an active run alone and also repairs a ledger entry that a crash left out.
- `reviews/amend.dropped-<n>.md` keeps discarded plan text.
- `finish` refuses protected branches, checks the merge on GitHub afterwards, and asks for the state of its own PR first.
- The watcher ends processes of a session that outlived an earlier watcher, and calls `settle` itself after each session.
- Starting the watcher clears a halt only when no file or outcome differs.
- The prompts for `"full"` live in `spec/AUTONOMY_FULL.md`, because `agents/orchestrator.md` is at its limit of 90 lines.
