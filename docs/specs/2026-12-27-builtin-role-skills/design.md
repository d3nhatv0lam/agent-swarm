# Design: Built-in skills for the roles, starting with UI design

> Status: APPROVED by the user on 2026-12-27. Not challenged by an independent subagent. The user agreed to build it without the swarm, except for one last live run.

## Context

The user expects a new project to have a useful skill for each subagent right after the install, with nothing to copy or configure. Today that is only partly true:

| Role | Built in today | Gap |
|---|---|---|
| `code-agent` | root-cause repair and simple code (in the prompt), section 4 of `d3n-ui-audit` for screens | nothing about how to design a screen |
| `test-agent` | `d3n-test-audit`, distilled from five repositories | none known |
| `ui-agent` | `d3n-ui-audit` | checks for defects, not whether a screen is easy to understand |
| `spec-reviewer`, `quality-reviewer` | `d3n-nfr-audit`, own checklists | none known; a benchmark showed no gain from `d3n-test-audit` for `quality-reviewer` |
| `security-agent`, `docs-agent` | own prompt only | not measured |

Evidence, from the live trial of 0.9.0 on 2026-12-27 (an expense app, three plans):

- Every `ui` review ended with `PASS`, yet the user called the screen crude and hard to understand. The form fills the first screen, the list starts at 905 px on an 844 px high screen, and two "Save" buttons stand close together.
- Neither the design nor the plan said anything about layout or look. The gap starts there, before any code.
- `init` and `start` say nothing about which role has which skill. In another project, a skill was copied to `agent-skills/` but never listed in the config, and nothing pointed that out.

## Goals & Non-Goals

### Goals

- **G1:** After the install, `code-agent` and `ui-agent` have a UI design skill in every project, with no copy and no config.
- **G2:** The screen layout is decided and shown to the user in the design, before code.
- **G3:** The user can see which skill each role has.
- **G4:** The skill ships only if a trial shows a better result.

### Non-Goals

- `d3n-swarm skill add`, downloads, favorites. They stay in the backlog, for skills that are a matter of taste.
- A skill for every role at once. Each one costs tokens in every run and needs its own proof.
- A fixed visual style, a component library or fonts for all projects.

## Design

### Part 1: the skill `d3n-ui-design`

`skills/d3n-ui-design/SKILL.md`, at most 120 lines, our own words; no text, data or script is copied. Sources, read on 2026-12-27:

| Source | License | Ideas used | Left out |
|---|---|---|---|
| [`pbakaus/impeccable`](https://github.com/pbakaus/impeccable) at `6e77654` | Apache-2.0 | how to think: job and primary task first, reading order and the squint test, grouping by proximity, density by frequency of use, words by function, familiar patterns for apps | its CLI, hooks, live mode and subagents; the bold modes for marketing pages; its own files `PRODUCT.md` and `DESIGN.md` |
| [`nextlevelbuilder/ui-ux-pro-max-skill`](https://github.com/nextlevelbuilder/ui-ux-pro-max-skill) at `6232af2` | MIT | concrete rules: one primary action, core content first on a phone, spacing and type scale, tabular figures, progressive disclosure, separate destructive actions, navigation | the Python search, the style, palette and font tables, stack guides; rules that `d3n-ui-audit` already has |

Where they disagree or a rule needs a number, the project's own design system wins, then `d3n-ui-audit`. Content:

1. **Tasks first:** list what the user does most often. The most frequent task and the most wanted answer are visible on the first screen.
2. **Screen map:** what belongs on the main screen, in a dialog, or behind settings. Rare actions do not take space from frequent ones.
3. **Hierarchy:** one primary action per view, one dominant number or heading, distinct labels for buttons that do different things.
4. **Spacing, type and color:** a small scale of each, used through the project's own variables. An existing design system always wins.
5. **Forms:** sensible defaults, and what happens to each field after saving. A value kept from the last entry must be visible.
6. **Words:** labels say what happens; an empty screen says what to do next.
7. **Self-check:** take screenshots with a short and a long list, narrow and wide, and answer: what is this screen for, what do I press, where is my data?

### Part 2: who uses it, and when

| Step | Change |
|---|---|
| `d3n-brainstorm`, dimension 5 | For a new or changed screen: a screen map and a simple mockup go into the design, and the user approves them with it |
| `d3n-plan-intake` | Copies the approved screen map into the contracts, so that workers and reviewers read the same text |
| `code-agent`, rule 8 | Reads `d3n-ui-design` too when the task changes what the user sees |
| `ui-agent` | Compares the screen with the approved screen map and answers the three questions of the self-check. A deviation from the map is `Important`. Taste is never a finding |

Tasks without a screen do not read the skill, so they cost nothing more.

### Part 3: the install

Add the skill to `EXPORTED_SKILLS` in `scripts/sync-adapters.mjs`. The installer, `update` and all four harness exports then handle it like the other six. A user's own skill of the same name is kept, as today.

### Part 4: show it

- `d3n-swarm init` prints one line per role: built-in skills, and those of the config.
- `init` and `start` warn about a folder `agent-skills/<name>/` with a `SKILL.md` that no role lists. The run goes on.

## Trial before it ships

Two plain Claude Code sessions, without the swarm, each in its own temporary clone of the demo app. So the only difference is the skill, and no code of agent-swarm changes yet.

1. Write the skill.
2. Both sessions get the same request ("make the app easy to understand"), the same model as a `normal` task of `code-agent`, and section 4 of `d3n-ui-audit`, which `code-agent` reads today. A gets nothing more, B also gets the new skill. Without A, an improvement could come from the request alone.
3. The user sees the screenshots as "1" and "2", without knowing which is which, and picks one.
4. Also recorded: position of the list and the total on a 390x844 screen, steps to add an expense, the 93 tests, console errors, cost.

**Ships when** the user picks B and B breaks no test and no check of `d3n-ui-audit`. One run per side is a signal, not proof. If A wins or both look alike, rewrite once and repeat; after that, drop the skill and keep only G2 and G3.

### Result (2026-12-27)

The user handed the choice over, so three subagents judged the screenshots without knowing which version had the skill. Two saw them in opposite orders; the third, on another model, played a user who is not technical.

| | A (without) | B (with the skill) |
|---|---|---|
| Judges (score of 10) | 5.5, 5.5, 7 | 8, 7.5, 8: preferred by all three |
| Start of the list at 390x844 (905 px in the first version) | 665 px | 443 px |
| Tests | 93 of 93 | 93 of 93; one test with a 5 s limit failed once while both suites ran at the same time, then passed twice |
| Horizontal overflow at 320 to 1280 px, console errors | none | none |
| Cost, time | 0.70 USD, 4.8 min | 1.02 USD, 6.8 min |

The skill ships. The request alone already improved the screen a lot; the skill added the order on a phone, clearer words and better forms. A was better on a wide screen, where B kept one narrow column, so the skill got one rule about width after the trial. That rule is not covered by this result.

The functional bugs of the demo app are fixed in a separate plan, so that they do not blur the comparison.

## Plans

| Plan | Content | Files (main ones) | Needs |
|---|---|---|---|
| Trial | above, no change of this repo | demo project only | approval |
| `01-ui-design-skill` | the skill, export, `code-agent` and `ui-agent` | `skills/d3n-ui-design/`, `scripts/sync-adapters.mjs`, `agents/code-agent.md`, `agents/ui-agent.md`, tests `sync-adapters`, `install`, `templates`, `doc-contracts`, `v3/review-loop` | trial passed |
| `02-design-step` | screen map in `d3n-brainstorm` and `d3n-plan-intake` | the two `SKILL.md`, their tests | 01 |
| `03-show-skills` | output of `init`, warning of `init` and `start` | `scripts/lib/cmd/init.mjs`, `start.mjs`, `scripts/lib/skills.mjs`, tests | none |

The plans are built directly, with the full test suite and one independent review, not with the swarm. README and CHANGELOG are updated in each. Before the PR, one live swarm run on a small project shows whether the roles use the skill.

## Acceptance

- A fresh `--local` install into an empty folder contains `d3n-ui-design`, and the exported `code-agent` names its real path. The same for Codex, Generic and the global install (automated tests).
- In a live run without any `skills` in the config, the log shows that `code-agent` read the skill for a screen task, and did not for a task without a screen.
- `init` lists the skills of all seven roles, and an unlisted `agent-skills/x` gives one warning.

### Result of the live run (2026-12-27)

A small reading-list page, built from an idea to `close` with the branch build, Claude Code on Linux, no `.swarm/config.json`, 6.72 USD:

- The design had a screen map and a text mockup, and the approval request showed both. The map reached the plan word for word.
- The `code-agent` of the screen task read `d3n-ui-design`; the one of the logic task did not. Its exit record has the map as built, the three answers, and a deviation from good practice that the map asked for. Both runs of `ui-agent` read the skill.
- The first `ui` review failed on contrast, not on taste, and passed after the fix.
- A separate, new planning session without any hint added `ui` to `reviews` and wrote `### Screens`. That was needed because neither `uiGlobs` nor `reviews` asks for a `ui` review by default.
- Not tried: Codex, Antigravity, Windows, a spec with several screen plans, a map without a design.

Still open: `ui-agent` lost 4 harmless reading commands to the hook in two reviews (for example `cat <skill>; echo ===`). It then used its file tool, so the review was complete.

## Risks

- **All apps look alike:** the skill gives questions and limits, no fixed style.
- **`ui-agent` fails runs over taste:** only deviations from the approved map count.
- **More tokens:** measured in the trial; the line limit is tested.
- **Text that nobody follows:** the acceptance reads the live log, not only the prompt.

## Later, one at a time

Skills for `security-agent` and `docs-agent` were tried on 2026-12-27 and dropped, because they did not help: see [`2026-12-27-normal-use`](../2026-12-27-normal-use/design.md).

## Decisions

- **D-1:** The user approves the mockup together with the design, with every value of `autonomy`. No new stop is added.

## Open Questions

None.
