# Design: skills per role

> Status: APPROVED (2026-12-25, by the user). Produced by `d3n-brainstorm`.

## Context

A skill for one role must today be named in `AGENTS.md`, which every role reads, or in the `## Contracts` of each plan. The user wants to give a role a skill from another repository, such as [`obra/superpowers`](https://github.com/obra/superpowers) or [`addyosmani/agent-skills`](https://github.com/addyosmani/agent-skills). Both are MIT and keep each skill in `skills/<name>/SKILL.md`, some with extra files (`references/`, `scripts/`).

What the code does today:
- Workers get their prompt from `d3n-swarm task brief <id>` (`scripts/lib/cmd/brief.mjs`), passed on verbatim.
- Reviewers get no brief. `review start` returns `scope`, which the orchestrator passes on unchanged.
- `spec-reviewer` and `quality-reviewer` may use shell reading commands only on files in the repo or the installed bundle.
- `.swarm/config.json` is checked against a schema that refuses unknown keys. In a linked worktree without its own config, the one of the primary checkout is used.

## Business Context

- **Goal:** choose per role which skills it follows, also skills from other repositories, without repeating them in each plan. (user)
- **Real scale:** one user, a few repositories, about 1 to 3 skills per role. (assumption)
- **Deadline and budget:** no date; small, one plan if possible (user). Little Claude quota left, so subagents run through `agy` (user).
- **Who operates it:** the user. (assumption)
- **Cost of a failure:** an agent works without a chosen skill, or a skill leads it to break a swarm rule. Both cost quota; no data is lost. (assumption)
- **Hard to change later:** the config key `skills`, the role names in it, and the path form.

## Goals & Non-Goals

### Goals
- G1: `.swarm/config.json` lists skill folders per role, for the three workers and the four reviewers.
- G2: a worker finds its skills in its brief, and a reviewer in what `review start` returns.
- G3: an agent can read a copied skill together with the files next to it (`references/`). Its `scripts/` get no extra permission: a role may run one only if it could run that command without the skill.
- G4: a listed skill that cannot be found is reported and never stops a run.
- G5: swarm rules win over a skill, and the agent is told so next to the list.
- G6: without `skills` in the config, all output stays as it is.

### Non-Goals
- Downloading, pinning or updating skills.
- Paths outside the repo.
- Skills for the orchestrator, which reads `AGENTS.md`.
- Skills per task or plan; `## Contracts` still serves that.

## Architecture

### Config

```json
{
  "schema": "d3n-swarm/config@1",
  "skills": {
    "code-agent": ["agent-skills/systematic-debugging"],
    "quality-reviewer": ["agent-skills/code-review-and-quality"]
  }
}
```

- Keys: `code-agent`, `test-agent`, `docs-agent`, `spec-reviewer`, `quality-reviewer`, `security-agent`, `ui-agent`. Any other key makes the config invalid.
- Each entry is a folder relative to the repo root, with `/` between its parts. Parts use letters, digits and `. _ @ + -`; `.` and `..` as a part, absolute paths, `~`, `\` and spaces do not match the schema.
- An invalid config is handled as today: `start` refuses. Only a well-formed path that leads to no usable skill is a warning.

### One helper

`scripts/lib/skills.mjs` exports the function that both commands and `start` use. For a role, it reads the config with `readConfig` and sorts the entries, in config order, into:
- **found:** `<entry>/SKILL.md` is a regular file whose real path is inside the real repo root. Returned as an absolute path (a relative one until the live test, see the backlog).
- **missing:** everything else, such as no folder, no `SKILL.md`, unreadable, or a symlink that leaves the repo. The reason is `not-found`.

For `review start` there is a second reason, `changed`: git reports a change against `HEAD` (the base of the run) or an untracked file in the real skill folder, or git cannot answer. Otherwise a worker could rewrite the instructions of its own reviewer.

Both commands return this shape, and only when the config lists at least one skill for the role. `review start` adds `workers`, the unchanged skills of each worker role with a task in the run, also for a reviewer without skills of its own (added after the live test):

```json
{ "skills": { "note": "...", "read": ["/repo/agent-skills/x/SKILL.md"], "missing": [{ "path": "agent-skills/y", "reason": "not-found" }] } }
```

`note` is left out when `read` is empty. Empty lists stay in the JSON.

Paths are resolved from the root of the worktree in which the command runs. The helper does not read or check the content of a skill.

### Where it shows up

| Command | With `skills` for the role | A missing skill |
|---|---|---|
| `start` | nothing | one `skill-missing` warning per role and entry, for all roles |
| `task brief` | field `skills`; in plain text a section `## skills` with the note, then one line per `SKILL.md` | in `missing`; in plain text a line that names it and tells the worker to go on and list it under `GAPS` |
| `review start` | field `skills`, also in the plain output, like `scope` | in `missing` |

The note is one constant: read each listed `SKILL.md` before you start, and the files it refers to when needed; paths in it are relative to its folder; your role, the brief and the plan win over a skill, so skip steps that tell you to commit, push, start subagents, or write outside your scope.

`agents/orchestrator.md` and `skills/agent-swarm/SKILL.md` get two rules each: leave `skills` to the reviewer, who reads them from `.swarm/current/orchestrator/skills-<kind>.json`, and name each missing skill in the final report; do not reopen a task only to remove what a worker's skill asks for. The prompts of workers do not change; reviewers read that file first.

The question a human sees when an agent proposes a config change (`CONTROLS` in `scripts/lib/config-edit.mjs`) says what `skills` controls: which instructions each role follows.

### Bringing in an outside skill

The README shows a manual copy: clone the other repository somewhere, `cp -RL` the skill folder (`-L` turns symlinks into files) into `agent-skills/`, read it, commit it, add it to the config. It also says:
- A reference to another skill, such as `superpowers:test-driven-development`, is not resolved. Copy and list that skill too if the role needs it.
- Any folder in the repo works, but harnesses load skills in folders such as `.agents/skills/` or `.claude/skills/` for every role by themselves.
- An older `d3n-swarm` refuses a config with `skills`. Update all installs before adding it.

## NFR & Data Scale

- Expected Data Scale: up to about 7 roles with 3 skills each.
- Performance Budget: no measurable target; a few file lookups per command. The hook does not call the helper.
- Verification Layer: unit and CLI integration — `node --test` with a temporary git repo, as for the other commands.

## Edge-Case Review (6 Dimensions)

- **Functional / Failure:** `skills` absent, `{}` or `[]` for a role gives no section, field or warning. The helper lists a duplicate entry once (the schema validator has no `uniqueItems`). A skill deleted during a run shows as missing in the next brief or review. A human's config edit during a run applies to the next brief or `review start`, as for `models`. In a linked worktree, a skill that was added only in the primary checkout shows as missing until its commit is in that branch. When every skill of a role is missing, the agent works without one and `read` is empty.
- **Data Scale / NFR:** only paths go into the prompt, not the text, so a 20 KB skill does not grow the brief.
- **Architecture:** one new helper; no change to `run.json`, `plan.json`, the hook rules or review evidence. A repeated (delta) review returns `skills` again.
- **Security:** a skill is instructions from a third party. It is in the repo, so it can be read in a diff. The hook enforces the same limits with or without a skill. The strict path form also keeps line breaks out of the brief. A reviewer never gets a skill that changed during the run (`changed`). Git does not report an ignored skill folder, so the README says to commit skills. A worker can still change a skill that another worker reads, if the plan's globs allow it; reviewers see that in the diff.
- **UI / UX:** N/A (CLI). Warnings use the existing plain-text form.
- **Verification Layer:** each AC is tested through the real CLI in plain text and `--json`. Whether agents follow the skill needs one live run per side (worker, reviewer) and is reported as not proven until then.

## ADRs

### ADR-01 — Skills are copied into the repo
- **Context:** reviewers cannot read outside the repo with shell commands, and skills are instructions that agents follow.
- **Decision:** only folders inside the repo.
- **Trade-off:** each repo keeps a copy that the user updates by hand. Rejected: outside paths (the hook must open up, other machines lack the skill, content changes unseen); download by the CLI (network, cache, too large for one plan).

### ADR-02 — A missing skill is a warning
- **Context:** the user prefers a run that goes on over one that is refused.
- **Decision:** warn at `start`, name it in `missing` of the brief and of `review start`, go on.
- **Trade-off:** an agent may work without a chosen skill. A malformed path or unknown role still refuses, because then the config as a whole cannot be trusted.

### ADR-03 — Pass paths, not the text
- **Context:** skills are 10 to 20 KB and refer to files next to them.
- **Decision:** the agent reads `SKILL.md` itself.
- **Trade-off:** nothing proves that it did. Putting the text into the prompt would repeat it for each task and break relative references.

### ADR-04 — The rule about conflicts stands next to the list
- **Context:** outside skills may say to commit or to start subagents.
- **Decision:** one note in the brief and in `review start`; no filter on the content.
- **Trade-off:** it is an instruction. The hook stops only what it stops today.

## Out of Scope

- `commands.readPaths` and reading outside the repo.
- Browser tools for `ui-agent`.
- Measuring whether a given skill makes results better.
