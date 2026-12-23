Distill `docs/LESSONS.md` only when a human asks you to. Never run this while a swarm run exists, and never automatically, also with `autonomy: "auto"`.

If `docs/lessons-distill.md` exists, an earlier session stopped after the approval. Do not propose again: go to section 2 and apply only the rows that are not done yet.

## 1. Propose

Read every lesson and propose one row per lesson. Every lesson has a row. Edit no file before the human approves the table.

`lesson | action | target | reason`

| Action | When it applies |
|---|---|
| `check` | A mechanical mistake: it becomes a test, lint rule or CLI check |
| `prompt` | It repeats for one role: one line in that role's prompt or in an existing skill. The lesson is removed only after that line exists |
| `merge` | It duplicates another lesson. The reader must still find every rule that holds |
| `remove` | It is outdated. The reason must be verifiable, for example what the lesson talks about no longer exists |
| `keep` | A judgement that still holds |

In a repo where the bundle is installed, you cannot edit the installed bundle, and the role and skill files that it exported into the repo are overwritten by the next install. Targets are that repo's tests, its `AGENTS.md` or its own skills.

A check too large for a small test goes to the repo's backlog, and its lesson stays.

## 2. Apply

1. Work on a branch. Before any other edit, save the approved table as `docs/lessons-distill.md` and commit it.
2. Apply only the approved rows, and mark each row `done` in that file in the same commit as its edit. With `check`, remove the lesson only after the check exists and was seen failing on the mistake.
3. Run the repo's tests.
4. Have the diff reviewed independently, with the table: every removed lesson must have an approved row whose action removes it.
5. End in a PR with the table in its description, and delete `docs/lessons-distill.md` in the last commit. The human decides on push and merge.

If 40 or more lessons remain, tell the user.
