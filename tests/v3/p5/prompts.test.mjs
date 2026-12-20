import { describe, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { exportAdapters } from "../../../scripts/sync-adapters.mjs";
import { REPO_ROOT, makeTempDir } from "../helpers.mjs";

const DELETED_SCRIPTS_RE = /check-(?:plan|task|close)(?:\\?\.mjs)?/i;
const PROMPT_AGENTS = ["orchestrator", "spec-reviewer", "quality-reviewer", "ui-agent"];

describe("AC-7 / TC-09: prompts and exported adapters reference no deleted scripts", () => {
  test("AC-7 / TC-09: canonical agent prompts and agent-swarm SKILL.md exist and contain no deleted script names", () => {
    const files = [
      ...PROMPT_AGENTS.map((a) => path.join(REPO_ROOT, "agents", `${a}.md`)),
      path.join(REPO_ROOT, "skills", "agent-swarm", "SKILL.md")
    ];

    for (const filePath of files) {
      assert.equal(fs.existsSync(filePath), true, `missing prompt file: ${filePath}`);
      const content = fs.readFileSync(filePath, "utf8");
      assert.doesNotMatch(content, DELETED_SCRIPTS_RE, `${filePath} must not reference deleted scripts`);
    }
  });

  test("AC-7 / TC-09: claude, codex, and generic adapter exports exist and contain no deleted script names", (t) => {
    for (const target of ["claude", "codex", "generic"]) {
      const outDir = makeTempDir(t, `swarm-p5-prompts-${target}-`);
      const res = exportAdapters({ target, outDir, bundleRoot: REPO_ROOT, preferAbsolute: false });

      const filesToCheck = [...res.skillFiles];
      assert.ok(res.skillFiles.length > 0, `${target}: expected exported skillFiles`);
      for (const agent of PROMPT_AGENTS) {
        if (target === "claude") {
          filesToCheck.push(path.join(res.agentsDir, `${agent}.md`));
        } else if (target === "codex") {
          filesToCheck.push(path.join(res.agentsDir, `${agent.replace(/-/g, "_")}.toml`));
        } else {
          filesToCheck.push(path.join(res.rolesDir, `${agent}.md`));
        }
      }

      for (const filePath of filesToCheck) {
        assert.equal(fs.existsSync(filePath), true, `${target}: missing exported file ${filePath}`);
        const content = fs.readFileSync(filePath, "utf8");
        assert.doesNotMatch(content, DELETED_SCRIPTS_RE, `${target} ${filePath} must not reference deleted scripts`);
      }
    }
  });
});
