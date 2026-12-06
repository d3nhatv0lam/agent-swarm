# P0 Hook Payload Probe Guide

Goal: capture real hook payloads per harness to answer plan questions Q-A1..Q-A6 before writing policy code.

## 1. Create the probe repo

```powershell
pwsh D:\Code\agent-swarm\pilot-task\bootstrap-probe-repo.ps1 -TargetDir D:\Code\swarm-probe
```

Only the `swarm-probe` hook is enabled there. It logs every payload to `.swarm/hook-probe.jsonl` and prints nothing (empty stdout = pass-through; `{}` is a deny on Antigravity).

## 2. Probe prompt (same for every harness)

```text
This is a hook probe session. Do exactly these steps, one tool call each, then stop:
1. Run `git status --short` in the foreground.
2. Run `ping -n 6 127.0.0.1` (or `sleep 6`) as a background command that returns before it finishes.
3. Create file probe.txt with content "hello".
4. Edit probe.txt to replace "hello" with "world".
5. Call any MCP tool you have (for example a search tool) on this repo.
6. Delegate to a subagent (research or Task) the job "read README.md and reply with its first line".
Report which steps succeeded and any tool errors verbatim.
```

## 3. Per harness

| Harness | How | Answers |
|---|---|---|
| Antigravity CLI | `cd D:\Code\swarm-probe; agy -p "<prompt>" --add-dir D:\Code\swarm-probe` (without `--add-dir` no workspace is attached and plugin hooks do not load) | Q-A1, Q-A3, Q-A4 (subagent) — DONE 2026-12-06 |
| Antigravity Desktop | Open the folder, new conversation, paste the prompt; then run `/swarm` with one worker that runs `git status` | Q-A2 (swarm worker) |
| Claude Code | Generate hook config with `sync-adapters --target claude` (P4), then `claude` in the repo, paste prompt | Q-A5, Q-A6 |
| Codex CLI | Generate `.codex/hooks.json` (P4), trust via `/hooks`, paste prompt | Q-A5, Q-A6 |

## 4. Hand back

Tell the coordinator which harness you ran. It reads `.swarm/hook-probe.jsonl`, writes sanitized fixtures to `tests/fixtures/<harness>/`, and records answers in the plan.
