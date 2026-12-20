# ADR-0004 — Human-only commands are recognized by TTY + typed plan id
- **Status:** Accepted (user choice)
- **Context:**
  - `pause`, `abort`, `takeover`, `resume` of a PAUSED run, and risky amendments (`E_AMEND_NEEDS_HUMAN`, ADR-0010) must come from the human.
  - Agents' shell tools have no TTY, and agy and Generic workers run no hooks.
  - Shell-text matching is the fragile F.1–F.4 class.
- **Decision:** The CLI refuses with `E_HUMAN_REQUIRED` unless `process.stdin.isTTY && process.stdout.isTTY` and the user types the plan id at the prompt.
- **Trade-off:**
  - The human must use a real terminal; a Claude Code `!` command may have no TTY.
  - A deliberate agent can fake a pty (`script -c`), so this stops mistakes, not malice. That matches the threat model: a cooperative but fallible agent.
