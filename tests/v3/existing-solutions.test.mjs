/** Existing solutions first (spec 2026-12-25-review-findings, plan 02, C-06 to C-10). */
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { exportAdapters } from "../../scripts/sync-adapters.mjs";
import { REPO_ROOT, makeTempDir } from "./helpers.mjs";

const read = (rel) => fs.readFileSync(path.join(REPO_ROOT, rel), "utf8").replace(/\r\n?/g, "\n");
const count = (text, part) => text.split(part).length - 1;

const C06 = "Before you write a part that is not trivial, take the first that fits: code already in the repo, the standard library or the platform, an installed dependency; only then write your own, as little as meets every acceptance criterion, and never less validation, error handling, security or accessibility. If a library that is not installed would replace much of the task, name it under `GAPS`.";
const C07 = "Also report code that rewrites a helper of the repo, a standard function or an installed library, and name the replacement, which must give the result that the plan asks for.";
const C08 = "For each part that is not trivial, name the helper of the repo, the standard function or the installed library to use, or say that it is own code. Propose a new package only when it saves much more than a few lines: look up its maintenance, licence, size, known vulnerabilities and the needed function in that version, never from memory, and list it in `packages`.";
const C09 = "When the decision is about something to build, one option is an existing solution (code in the repo, the standard library or the platform, an installed dependency, or a maintained library that you looked up), or the ADR says why none fits.";

// The changed lines as they were before this plan.
const RULE3 = "3. **Code-Simplify & Deep Modules:** Follow YAGNI — prefer cohesive deep modules with narrow interfaces, avoid shallow pass-through wrappers, and never add speculative helpers for hypothetical future use.";
const ITEM3 = "3. **Deep Modules & Code-Simplify:** Flag shallow pass-through wrappers that force callers to duplicate logic, speculative helpers (YAGNI), dead code, or duplication.";
const INTAKE4 = "  4. **Contracts (Source-Grounded)** — frozen interfaces shared across lanes (signatures, DTOs, CLI flags, exit codes, file formats), or `None`. Verify every existing internal/library signature directly in source/types (tag unverified APIs `UNVERIFIED` until checked); `d3n-swarm task brief` automatically injects `## Contracts` into worker briefs.";
const PACKAGES = "     **New packages:** a worker can install only what its task lists in `packages` (npm, pnpm, yarn or bun, in the repo root), for example `\"packages\": [\"react\", \"vite@^7\"]`. Use one small first task for all new packages of the plan, without `acs`: it owns `package.json` and the lockfile, and every task that needs the packages depends on it, the test tasks too. Check that git ignores `node_modules` and everything else that the test command generates, such as `__pycache__/`, before `start`. Workspaces, other tools, and removing or updating packages need the human, before `start`.";
const BULLET3 = "- For every major architectural or product decision, present **2–3 concrete options with trade-offs** before locking the choice.";

/** Lines of the one `## ` section whose heading starts with `heading`. */
function section(text, heading) {
  const parts = text.split(/^## /m).filter((p) => p.startsWith(heading));
  assert.equal(parts.length, 1, `sections "${heading}"`);
  return parts[0].split("\n").slice(1);
}

/** The numbered lines of a section, and that they are numbered 1 to `total`. */
function numbered(lines, indent, total) {
  const items = lines.filter((l) => new RegExp(`^${indent}\\d+\\. `).test(l));
  assert.deepEqual(items.map((l) => Number.parseInt(l.trim(), 10)), Array.from({ length: total }, (_, i) => i + 1));
  return items;
}

/** The changed line is the old line, a space, the new text; the text occurs once in the file. */
function checkLine(text, line, old, added) {
  assert.equal(line, `${old} ${added}`);
  assert.equal(count(text, added), 1, "once in the file");
}

const CHECKS = {
  "AC-1 / TC-01: rule 3 of code-agent ends with C-06, rules 1 to 8": {
    rel: "agents/code-agent.md",
    word: ["installed dependency", "new dependency"],
    check: (text) => checkLine(text, numbered(section(text, "Rules"), "", 8)[2], RULE3, C06)
  },
  "AC-2 / TC-02: item 3 of the quality-reviewer checklist ends with C-07, items 1 to 6": {
    rel: "agents/quality-reviewer.md",
    word: ["that the plan asks for", "that the worker asks for"],
    check: (text) => checkLine(text, numbered(section(text, "Checklist"), "", 6)[2], ITEM3, C07)
  },
  "AC-3 / TC-03: item 4 of d3n-plan-intake ends with C-08, item 3 still ends with New packages": {
    rel: "skills/d3n-plan-intake/SKILL.md",
    word: ["never from memory", "even from memory"],
    check: (text) => {
      const lines = section(text, "2. ");
      const item4 = numbered(lines, "  ", 7)[3];
      checkLine(text, item4, INTAKE4, C08);
      assert.equal(lines[lines.indexOf(item4) - 1], PACKAGES);
    }
  },
  "AC-4 / TC-04: the third bullet of section 3 of d3n-brainstorm ends with C-09": {
    rel: "skills/d3n-brainstorm/SKILL.md",
    word: ["why none fits", "why one fits"],
    check: (text) => {
      const bullets = section(text, "3. ").filter((l) => l.startsWith("- "));
      assert.equal(bullets.length, 3);
      checkLine(text, bullets[2], BULLET3, C09);
    }
  }
};

describe("C-06 to C-09: the four prompts", () => {
  for (const [name, { rel, word, check }] of Object.entries(CHECKS)) {
    test(name, () => check(read(rel)));

    test(`TC-05: ${rel} with one word of the new text changed is refused`, () => {
      const text = read(rel);
      check(text);
      const changed = text.replace(...word);
      assert.notEqual(changed, text, "the change did nothing");
      assert.throws(() => check(changed), assert.AssertionError);
    });
  }
});

describe("AC-5: exports of the two roles", () => {
  const EXPORTS = {
    claude: (role) => `.claude/agents/${role}.md`,
    codex: (role) => `.codex/agents/${role.replace("-", "_")}.toml`,
    generic: (role) => `.agent-swarm/roles/${role}.md`
  };
  for (const [target, file] of Object.entries(EXPORTS)) {
    test(`AC-5 / TC-06: the ${target} export has the old text, then C-06 and C-07`, (t) => {
      const outDir = makeTempDir(t);
      exportAdapters({ target, outDir, bundleRoot: REPO_ROOT });
      for (const [role, old, added] of [["code-agent", RULE3, C06], ["quality-reviewer", ITEM3, C07]]) {
        const text = fs.readFileSync(path.join(outDir, file(role)), "utf8").replace(/\r\n?/g, "\n");
        const lines = text.split("\n").filter((l) => l.startsWith(old));
        assert.equal(lines.length, 1, `${role}: one changed line`);
        checkLine(text, lines[0], old, added);
      }
    });
  }
});
