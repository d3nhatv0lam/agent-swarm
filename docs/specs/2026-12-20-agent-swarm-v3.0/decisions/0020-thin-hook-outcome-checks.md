# ADR-0020 — The hook stops plain dangerous commands; state checks catch the rest
- **Status:** Accepted (user decision, 2026-12-20). Replaces the approach of `05-shell-matcher` (aborted, `d7c264e` on `v3-p5`).
- **Context:**
  - Plan 05 asked the hook to decide, from shell text, every file a command writes. Shell text does not hold that answer: it depends on quoting, expansion, the current directory, wrappers and other interpreters.
  - Seven spec reviews, one quality review and one security review ran, and all failed. Fixes opened new defects. The last code wrongly denied 10 of 91 everyday commands, including `timeout 120 npm test 2>&1 | tail -5` (`plans/05-shell-matcher/FINDINGS.md`).
  - "Deny every spelling" has no end point, so a reviewer can always find one more.
  - The threat model is unchanged (ADR-0004): a cooperative agent that makes mistakes, not a malicious one.
- **Decision:**
  1. **One pass, plain forms only.** The hook reads a command once and looks for a short table of dangerous commands in their ordinary spelling. It does not track the current directory, expand variables or read other languages. What it does not recognise passes.
  2. **Split by whether the damage can be undone.**

     | Group | Examples | Hook | Behind it |
     |---|---|---|---|
     | publish, deploy | `git push`, `gh pr merge`, `npm publish`, `terraform apply` | ask the human when idle, deny while a run exists (ADR-0018) | branch protection on the host (recommended) |
     | work-losing git | `git reset --hard`, `git clean -fd`, `git stash`, `git restore` | deny while a run exists | none |
     | state, bundle, hook config | `rm -rf .swarm`, `echo x > .claude/settings.json` | deny | run state: seal (P5b); bundle and hook config: none |
     | history | `git commit`, `git rebase` | deny while a run exists | HEAD check at `task done` and `close` (R-011) |
     | dependency install | `npm install x` | deny while a run exists | diff gate (R-020) |
     | writes outside the repo | `echo x > /opt/y` | file tools as today; shell passes | none; an OS sandbox is after v3.0 |
     | test-skipping flags | `--passWithNoTests` | pass | `verify` runs the configured command (P4) |

  3. **Acceptance is a frozen list**, `contracts/hook-corpus.json`: commands that must pass commands that must be denied, and commands that must ask the human. "Denies every form of X" is not an acceptance criterion.
  4. **When the two pull apart, everyday commands win.** A wrong denial of an ordinary command is worse than a missed rare spelling.
  5. **Review bar for hook code.** Important or Critical: a corpus row with the wrong result, an ordinary command denied, a plain spelling of a table row passing, a crash or a hang. Minor, recorded as a known limit: a rare spelling that passes.
- **Supersedes:** spec P5-AC1, P5-AC2, P5-AC3 and P5-AC5 (shell and file-tool outside-repo policy), and the shell half of P5-AC8. ADR-0018 stays.
- **Trade-off:**
  - A rare spelling can damage run state. P5b detects it afterwards and lets the human restore it; until P5b lands nothing does.
  - A rare spelling can also publish. Nothing local can undo that, so the host's branch protection is the real barrier.
  - A deleted hook config that git ignores is not noticed.
  - Commands that only mention a table row in their own position, such as a script named `push`, are judged by the table, not by effect.
