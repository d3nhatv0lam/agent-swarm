# Frozen Contracts & Invariant Registry — One `autonomy` switch for hands-off runs

## Invariants

- **INV-01** — With `autonomy` missing or `"manual"`, agents and commands behave as before, except that `close` also returns the value.
- **INV-02** — No agent commits, pushes or changes history while a run exists, whatever `autonomy` says.
- **INV-03** — `autonomy` never affects `publish.mode`. The hook files `hook-rules.mjs`, `guard-v3.mjs` and `publish.mjs` do not change.
- **INV-04** — Every review, `verify`, scope gate, overlap check and retry cap still applies.
- **INV-05** — No new error codes, dependencies, CLI commands or git processes.
- **INV-06** — Existing assertions are not weakened. Only the test edits listed in each plan are allowed.
- **INV-07** — User docs for plan 01 are written in plan 02. Their absence is not a finding in plan 01; both ship in one PR.

## Contracts

### C-01 — Config key
- `.swarm/config.json` accepts the optional top-level `autonomy`: `"manual"` or `"auto"`, default `"manual"`. Any other value makes the config invalid.

### C-02 — `close` output
- A successful `close` adds `autonomy: "manual" | "auto"` to its JSON result, and the line `autonomy: <value>` to its plain-text output, after `handover:`.
- The value is read during that `close`, from the config that `readConfig()` finds. In a linked worktree without its own config, that is the primary checkout's file.
- A missing config or key gives `"manual"`. An invalid config makes `close` refuse with `E_PLAN_INVALID`, as today.

### C-03 — Merge policy of a parallel group
- `verify-merge` picks `mergePolicy` in this order:
  1. The spec on the target branch cannot be read, does not match `spec.schema.json`, or has a `groups` key that no plan uses as its `group` → `manual`. A misspelled "manual" must not open the gate.
  2. The committed spec sets `groups.<name>.merge` → that value.
  3. The committed spec does not set it → the config's `autonomy`, or `manual` when that is missing.
- An invalid config still makes the command refuse, as today.
- `--apply` into a protected branch is still refused, before the policy is used.

### C-04 — Hands-off flow (prompts)
- **Trigger:** `close` succeeded and returned `autonomy: "auto"`. Only the orchestrator acts, and only while no run exists in that worktree.
- **Before the first plan:** read `autonomy` from `.swarm/config.json`. If it is `"auto"`, check that a remote exists and `gh auth status` succeeds. If not, tell the human now that the flow will stop before the push.
- **Commit:** right after `close`, run `git add -A`, then `git reset -q -- .swarm`, and commit once per plan with a Conventional Commits message that names the plan id. Never use `--no-verify`. Apart from `.swarm/`, the tree must be clean afterwards. Do not use an exclude pathspec: `git add` exits 1 with it when `.swarm/` is ignored.
- **Continue:** given a spec directory, run the next `READY` plan from `spec status`, always read in the primary checkout. Given a plan directory, do not start other plans; if that plan is in a parallel group, stop after the commit.
- **Parallel group:** for plans with a `group`, use `spec worktree list <specDir> --group <g>` instead of `spec status`: until the merge, the primary checkout still shows them as `READY`.
  - Run `spec worktree open` only when that list is empty. Run and commit each plan only in its own worktree.
  - When every member is `closed` and not `dirty`, run `verify-merge --apply` from the primary checkout. Never replace it with a manual `git merge`. Then go back to `spec status`.
  - Keep the group's worktrees and list them in the report; the human removes them.
- **Lessons in a group:** each plan keeps its lessons in `handover.md` and writes `Lessons: none — collected after the group merge`. After the merge, the orchestrator adds them to `docs/LESSONS.md` in one commit.
- **Final check:** on the last commit, run `verify.test` from the config. When it is not set, run each different `verify.test` of the plans, or `npm test` when no plan has one.
- **Push:** `git push -u origin <branch>`, with the branch named and never forced.
- **PR:** before the push, check whether the branch has an open PR and whether it is a draft. A ready PR is a stop (C-05). The push updates a draft PR; add a comment that the run was hands-off. Without an open PR, create one with `gh pr create --draft`, and add `--base <defaultBranch>` only when the config sets it. Its body says that the run was hands-off (`autonomy: auto`).
- **Resume:** when a new session is given a spec whose plans are all `CLOSED`, the tree is clean and `autonomy` is `"auto"`, continue at the lessons commit if a group's lessons are missing from `docs/LESSONS.md`, then the final check, push and PR.
- **Report:** commits, test result, PR link and `autonomy: auto`.

### C-05 — Stop rules (prompts)
- The orchestrator stops, pushes nothing more, keeps the local work and reports the reason and the next command when:
  - a retry cap is reached, a review stays `INCONCLUSIVE`, or an amendment needs a human;
  - `close` refuses and the normal fix loop cannot solve it;
  - the commit fails, or the tree is dirty after it;
  - `verify-merge` refuses, or tests fail after the merge or in the final check;
  - the branch already has an open PR that is not a draft. Stop before the push, and do not change the PR's state;
  - the push is rejected, or the hook asks or denies;
  - there is no remote, `gh` is missing or not logged in, or drafts are not supported. Never open a ready PR instead.
- If a new session finds a closed plan that was never committed, it asks the human. Nothing proves that the files are still the reviewed ones.
