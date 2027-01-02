---
name: d3n-light
description: Light mode of agent-swarm for a clear request that one session can hold - you build it with tests, one fresh subagent reviews and fixes it, and you prove the result. Use for /d3n-light, or when the full swarm is more than the task needs.
---

# Light mode (`d3n-light`)

You build, somebody who did not see you build reviews and fixes, you prove the result. No plan files, no run, no lanes. Do every step, and do the review once.

## 1. Check
1. Run `d3n-swarm status --json`. If a run is `active`, stop and tell the user: it has to be closed or aborted first. If the command is missing, look for `.swarm/current/run.json` instead.
2. `git status --short` must be empty. If it is not, ask the user what to do with the changes; never stash, reset or delete them. Without a git repository or without a commit, ask before you create one.
3. On a protected branch (`main`, `master`, `defaultBranch` or `publish.protectedBranches` of `.swarm/config.json`), create a feature branch with `git switch -c <name>`.
4. Keep the base commit: `git rev-parse HEAD`.
5. Read `docs/LESSONS.md`, if there is one, and the code that the change touches. Ask only what changes the result and what neither the request nor the repo answers, all in one message. With `autonomy` `"auto"` or `"full"` in `.swarm/config.json`, decide it yourself and name the decision in the report.

If the request is too vague to say when it is done, stop and suggest `d3n-brainstorm`. If one session cannot hold it, suggest the full swarm (`agent-swarm`).

## 2. Build
Write the code, its tests and the docs that it makes wrong. For a screen, follow `<bundle>/skills/d3n-ui-design/SKILL.md` and section 4 of `<bundle>/skills/d3n-ui-audit/SKILL.md`. Then run the whole test command: `verify.test` of `.swarm/config.json`, else the one of the repo. Go on only when it passes. After two failed attempts at the same error, stop and report.

Do not commit before the review, and never run `git stash`, `git reset --hard`, `git restore` or `git clean`: nothing guards your work here.

## 3. Review and fix
Start **one** new subagent that may edit files and run commands: the general-purpose one of your harness (Claude Code `Agent(subagent_type="general-purpose")`, Antigravity `invoke_subagent(TypeName="self")`), not a role of the swarm, because those may not touch every file. Do not give it a cheaper model than your own. Its prompt is this text and nothing else:

```text
Someone else made the change below in this repo; `git diff <base>` and `git status` show it, and new files are untracked. Review it against the request, critically and as a whole, and fix every problem that you find. The result has to be ready to use. Run it, do not only read it. Add a test that fails without the fix for each wrong behavior that you fix. Never delete, weaken or skip a test. Do not commit, push, stash or reset. At the end, list each problem with its fix and its test, and what you could not check.

<request>
<the request and every later answer of the user, word for word and in order; for a request in a file, its path>
</request>
```

Do not add a summary, your doubts or your decisions: they would tell it what to believe. Wait for it, and change nothing while it works.

If there is no such subagent, or it stops before it reports, the work is **not reviewed**. Say so in the first line of the report, and give the user the text above for a new session.

## 4. Prove
1. Read every change that the reviewer made. Undo one only when it contradicts the request or breaks something, and name it in the report.
2. Look in `git diff <base>` for deleted, weakened or skipped tests.
3. Run the whole test command again. A result from before the review does not count.

## 5. Report
- What was built, in a few sentences, and how to try it.
- What the review found and fixed, or that it found nothing.
- The test command and its result.
- What nobody checked, such as a screen that was not opened in a browser, and decisions that you made for the user.

With `autonomy` missing or `"manual"`, leave the changes uncommitted, and commit, push or open a PR only when the user asks. With `"auto"` or `"full"`, commit, push the feature branch and open a **draft** PR with `gh pr create --draft`, unless the work is not reviewed or a test fails. Never merge, release, publish, deploy or push to a protected branch.
