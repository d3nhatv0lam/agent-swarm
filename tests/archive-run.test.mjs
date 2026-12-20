import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { ARCHIVE_ENTRIES, archiveRun, planArchive, runCli } from "../scripts/archive-run.mjs";

const NOW = new Date(2026, 11, 19, 18, 5);
const STAMP = "20261219-1805";
const CLOSED_MEMORY =
  "# x\n- **Status:** `CLOSED`\n- **Source Plan:** `docs/tasks/2026-12-18-x/plans/01-a.md`\n";
const JSON_KEYS = ["ok", "destination", "moved", "skipped", "reason"];

function tempRepo(t, files = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "swarm-archive-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(root, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content);
  }
  return root;
}

function makeStream() {
  return {
    chunks: [],
    write(s) {
      this.chunks.push(String(s));
    },
    text() {
      return this.chunks.join("");
    }
  };
}

test("TC-01: archive happy path moves present ARCHIVE_ENTRIES in order and preserves runtime files", (t) => {
  const root = tempRepo(t, {
    ".swarm/SHARED_MEMORY.md": CLOSED_MEMORY,
    ".swarm/roles.json": JSON.stringify({ roles: {} }),
    ".swarm/inbox.md": "[done]\n",
    ".swarm/CHECKPOINT.md": "# Checkpoint\n",
    ".swarm/reviews/spec.md": "# Review: spec\n",
    ".swarm/artifacts/note.txt": "artifact\n",
    ".swarm/handovers/01-a-close.md": "# Close\n",
    ".swarm/swarm.config.json": "{}",
    ".swarm/worktrees/wt1/file.txt": "wt\n",
    ".swarm/.runner.lock": "lock",
    ".swarm/briefs/T-1.md": "brief\n"
  });

  const expectedMoved = [
    "SHARED_MEMORY.md",
    "roles.json",
    "inbox.md",
    "CHECKPOINT.md",
    "reviews",
    "artifacts",
    "handovers"
  ];
  const expectedSkipped = ["lessons.draft.md", ".hook-sessions.json"];
  const expectedDest = `.swarm/runs/2026-12-18-x/01-a-${STAMP}`;

  assert.deepEqual(
    expectedMoved,
    ARCHIVE_ENTRIES.filter((entry) => !expectedSkipped.includes(entry))
  );

  const planned = planArchive(root, { now: NOW });
  assert.equal(planned.ok, true);
  assert.equal(planned.destination, expectedDest);
  assert.deepEqual(planned.entries, expectedMoved);
  assert.equal(planned.reason, null);
  assert.equal(fs.existsSync(path.join(root, ".swarm/runs")), false);

  const res = archiveRun(root, { now: NOW });
  assert.deepEqual(Object.keys(res), JSON_KEYS);
  assert.equal(res.ok, true);
  assert.equal(res.destination, expectedDest);
  assert.deepEqual(res.moved, expectedMoved);
  assert.deepEqual(res.skipped, expectedSkipped);
  assert.equal(res.reason, null);

  for (const entry of expectedMoved) {
    assert.equal(fs.existsSync(path.join(root, ".swarm", entry)), false, `removed from .swarm: ${entry}`);
    assert.equal(fs.existsSync(path.join(root, expectedDest, entry)), true, `moved to dest: ${entry}`);
  }
  for (const kept of ["swarm.config.json", "worktrees/wt1/file.txt", ".runner.lock", "briefs/T-1.md"]) {
    assert.equal(fs.existsSync(path.join(root, ".swarm", kept)), true, `kept in .swarm: ${kept}`);
  }

  const jsonRoot = tempRepo(t, {
    ".swarm/SHARED_MEMORY.md": CLOSED_MEMORY,
    ".swarm/inbox.md": "ok\n"
  });
  const jsonOut = makeStream();
  const jsonErr = makeStream();
  assert.equal(runCli(["--repo", jsonRoot, "--json"], { stdout: jsonOut, stderr: jsonErr }), 0);
  assert.equal(jsonErr.text(), "");
  const parsed = JSON.parse(jsonOut.text());
  assert.deepEqual(Object.keys(parsed), JSON_KEYS);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.reason, null);
  assert.match(parsed.destination, /^\.swarm\/runs\/2026-12-18-x\/01-a-\d{8}-\d{4}$/);
  assert.deepEqual(parsed.moved, ["SHARED_MEMORY.md", "inbox.md"]);

  const humanRoot = tempRepo(t, {
    ".swarm/SHARED_MEMORY.md": CLOSED_MEMORY,
    ".swarm/inbox.md": "ok\n",
    ".swarm/roles.json": "{}"
  });
  const humanOut = makeStream();
  const humanErr = makeStream();
  assert.equal(runCli(["--repo", humanRoot], { stdout: humanOut, stderr: humanErr }), 0);
  assert.equal(humanErr.text(), "");
  assert.match(humanOut.text().trim(), /^archived 3 entries to \.swarm\/runs\/2026-12-18-x\/01-a-\d{8}-\d{4}$/);
});

test("TC-02: archive routes adhoc, invalid, weird, and missing Source Plan under _adhoc", (t) => {
  const cases = [
    ["docs/plans/2026-12-14-foo.md", `.swarm/runs/_adhoc/2026-12-14-foo-${STAMP}`],
    ["docs/tasks/../plans/x.md", `.swarm/runs/_adhoc/x-${STAMP}`],
    ["docs/tasks/BAD/plans/01-a.md", `.swarm/runs/_adhoc/01-a-${STAMP}`],
    ["docs/plans/Weird Name!!.md", `.swarm/runs/_adhoc/weird-name-${STAMP}`],
    [null, `.swarm/runs/_adhoc/run-${STAMP}`]
  ];

  for (const [sourcePlan, expectedDest] of cases) {
    const memory =
      sourcePlan === null
        ? "# x\n- **Status:** `CLOSED`\n"
        : `# x\n- **Status:** \`CLOSED\`\n- **Source Plan:** \`${sourcePlan}\`\n`;
    const root = tempRepo(t, { ".swarm/SHARED_MEMORY.md": memory });
    const planned = planArchive(root, { now: NOW });
    assert.equal(planned.ok, true, String(sourcePlan));
    assert.equal(planned.destination, expectedDest, String(sourcePlan));

    const res = archiveRun(root, { now: NOW });
    assert.equal(res.ok, true, String(sourcePlan));
    assert.equal(res.destination, expectedDest, String(sourcePlan));
    assert.equal(fs.existsSync(path.join(root, expectedDest, "SHARED_MEMORY.md")), true);
  }
});

test("TC-03: archive appends -2 then -3 on destination collision", (t) => {
  const baseRel = `.swarm/runs/2026-12-18-x/01-a-${STAMP}`;

  const root2 = tempRepo(t, {
    ".swarm/SHARED_MEMORY.md": CLOSED_MEMORY,
    [`${baseRel}/existing.txt`]: "taken\n"
  });
  const res2 = archiveRun(root2, { now: NOW });
  assert.equal(res2.ok, true);
  assert.equal(res2.destination, `${baseRel}-2`);
  assert.equal(fs.existsSync(path.join(root2, `${baseRel}-2`, "SHARED_MEMORY.md")), true);

  const root3 = tempRepo(t, {
    ".swarm/SHARED_MEMORY.md": CLOSED_MEMORY,
    [`${baseRel}/existing.txt`]: "taken\n",
    [`${baseRel}-2/existing.txt`]: "taken\n"
  });
  const res3 = archiveRun(root3, { now: NOW });
  assert.equal(res3.ok, true);
  assert.equal(res3.destination, `${baseRel}-3`);
  assert.equal(fs.existsSync(path.join(root3, `${baseRel}-3`, "SHARED_MEMORY.md")), true);
});

test("TC-04: archive refuses missing, ACTIVE, status-less, and DRAFT runs with exit 2", (t) => {
  const cases = [
    ["missing SHARED_MEMORY", null, "missing .swarm/SHARED_MEMORY.md"],
    [
      "ACTIVE run",
      "# x\n- **Status:** `ACTIVE`\n- **Source Plan:** `docs/tasks/2026-12-18-x/plans/01-a.md`\n",
      "run is ACTIVE"
    ],
    ["no Status line", "# x\n- **Source Plan:** `docs/tasks/2026-12-18-x/plans/01-a.md`\n", "run is not CLOSED"],
    [
      "DRAFT run",
      "# x\n- **Status:** `DRAFT`\n- **Source Plan:** `docs/tasks/2026-12-18-x/plans/01-a.md`\n",
      "run is not CLOSED"
    ]
  ];

  for (const [label, memory, expectedReason] of cases) {
    const files = {
      ".swarm/inbox.md": "keep\n",
      ".swarm/roles.json": "{}"
    };
    if (memory !== null) {
      files[".swarm/SHARED_MEMORY.md"] = memory;
    }
    const root = tempRepo(t, files);

    const res = archiveRun(root, { now: NOW });
    assert.deepEqual(Object.keys(res), JSON_KEYS, label);
    assert.equal(res.ok, false, label);
    assert.equal(res.destination, null, label);
    assert.deepEqual(res.moved, [], label);
    assert.equal(res.reason, expectedReason, label);

    const stdout = makeStream();
    const stderr = makeStream();
    assert.equal(runCli(["--repo", root], { stdout, stderr }), 2, label);
    assert.equal(stdout.text(), "", label);
    assert.equal(stderr.text().trim(), `archive-run: ${expectedReason}`, label);

    const jsonOut = makeStream();
    const jsonErr = makeStream();
    assert.equal(runCli(["--repo", root, "--json"], { stdout: jsonOut, stderr: jsonErr }), 2, label);
    const parsed = JSON.parse(jsonOut.text());
    assert.deepEqual(Object.keys(parsed), JSON_KEYS, label);
    assert.equal(parsed.ok, false, label);
    assert.equal(parsed.reason, expectedReason, label);

    assert.equal(fs.existsSync(path.join(root, ".swarm/inbox.md")), true, label);
    assert.equal(fs.existsSync(path.join(root, ".swarm/roles.json")), true, label);
    assert.equal(fs.existsSync(path.join(root, ".swarm/runs")), false, label);
  }
});

test("TC-05: archive refuses symlinks before moving any entry", async (t) => {
  await t.test("reviews symlink to outside directory", (st) => {
    const outside = tempRepo(st, { "secret.txt": "x\n" });
    const root = tempRepo(st, {
      ".swarm/SHARED_MEMORY.md": CLOSED_MEMORY,
      ".swarm/inbox.md": "keep\n"
    });
    try {
      fs.symlinkSync(outside, path.join(root, ".swarm/reviews"));
    } catch (err) {
      if (err?.code === "EPERM" || err?.code === "EACCES") {
        st.skip("symlink EPERM");
        return;
      }
      throw err;
    }

    const res = archiveRun(root, { now: NOW });
    assert.equal(res.ok, false);
    assert.equal(res.destination, null);
    assert.deepEqual(res.moved, []);
    assert.equal(res.reason, "symlink or junction: .swarm/reviews");
    assert.equal(fs.existsSync(path.join(root, ".swarm/SHARED_MEMORY.md")), true);
    assert.equal(fs.existsSync(path.join(root, ".swarm/inbox.md")), true);

    const stdout = makeStream();
    const stderr = makeStream();
    assert.equal(runCli(["--repo", root], { stdout, stderr }), 2);
    assert.equal(stderr.text().trim(), "archive-run: symlink or junction: .swarm/reviews");
  });

  await t.test("symlink inside artifacts directory", (st) => {
    const outside = tempRepo(st, { "target.txt": "x\n" });
    const root = tempRepo(st, {
      ".swarm/SHARED_MEMORY.md": CLOSED_MEMORY,
      ".swarm/inbox.md": "keep\n",
      ".swarm/artifacts/ok.txt": "ok\n"
    });
    try {
      fs.symlinkSync(path.join(outside, "target.txt"), path.join(root, ".swarm/artifacts/bad-link"));
    } catch (err) {
      if (err?.code === "EPERM" || err?.code === "EACCES") {
        st.skip("symlink EPERM");
        return;
      }
      throw err;
    }

    const res = archiveRun(root, { now: NOW });
    assert.equal(res.ok, false);
    assert.equal(res.destination, null);
    assert.deepEqual(res.moved, []);
    assert.equal(res.reason, "symlink or junction: .swarm/artifacts/bad-link");
    assert.equal(fs.existsSync(path.join(root, ".swarm/SHARED_MEMORY.md")), true);
    assert.equal(fs.existsSync(path.join(root, ".swarm/inbox.md")), true);
  });

  await t.test(".swarm/runs symlink to outside directory", (st) => {
    const outside = tempRepo(st, {});
    const root = tempRepo(st, {
      ".swarm/SHARED_MEMORY.md": CLOSED_MEMORY,
      ".swarm/inbox.md": "keep\n"
    });
    try {
      fs.symlinkSync(outside, path.join(root, ".swarm/runs"));
    } catch (err) {
      if (err?.code === "EPERM" || err?.code === "EACCES") {
        st.skip("symlink EPERM");
        return;
      }
      throw err;
    }

    const res = archiveRun(root, { now: NOW });
    assert.equal(res.ok, false);
    assert.equal(res.destination, null);
    assert.deepEqual(res.moved, []);
    assert.equal(res.reason, "symlink or junction: .swarm/runs");
    assert.equal(fs.existsSync(path.join(root, ".swarm/SHARED_MEMORY.md")), true);
    assert.equal(fs.existsSync(path.join(root, ".swarm/inbox.md")), true);
  });
});

test("TC-05: archive --dry-run prints plan without moving entries or creating runs", (t) => {
  const root = tempRepo(t, {
    ".swarm/SHARED_MEMORY.md": CLOSED_MEMORY,
    ".swarm/roles.json": "{}",
    ".swarm/inbox.md": "ok\n"
  });

  const res = archiveRun(root, { now: NOW, dryRun: true });
  assert.equal(res.ok, true);
  assert.equal(res.destination, `.swarm/runs/2026-12-18-x/01-a-${STAMP}`);
  assert.deepEqual(res.moved, ["SHARED_MEMORY.md", "roles.json", "inbox.md"]);
  assert.equal(res.reason, null);
  assert.equal(fs.existsSync(path.join(root, ".swarm/runs")), false);

  const stdout = makeStream();
  const stderr = makeStream();
  assert.equal(runCli(["--repo", root, "--dry-run"], { stdout, stderr }), 0);
  assert.equal(stderr.text(), "");
  const lines = stdout.text().trim().split(/\r?\n/);
  assert.match(lines[0], /^would archive 3 entries to \.swarm\/runs\/2026-12-18-x\/01-a-\d{8}-\d{4}$/);
  assert.deepEqual(lines.slice(1), ["- SHARED_MEMORY.md", "- roles.json", "- inbox.md"]);
  assert.equal(fs.existsSync(path.join(root, ".swarm/SHARED_MEMORY.md")), true);
  assert.equal(fs.existsSync(path.join(root, ".swarm/roles.json")), true);
  assert.equal(fs.existsSync(path.join(root, ".swarm/inbox.md")), true);
  assert.equal(fs.existsSync(path.join(root, ".swarm/runs")), false);
});

test("TC-05: archive rolls back already-moved entries when renameSync fails on 3rd call", (t) => {
  const root = tempRepo(t, {
    ".swarm/SHARED_MEMORY.md": CLOSED_MEMORY,
    ".swarm/roles.json": '{"ok":true}',
    ".swarm/inbox.md": "inbox\n",
    ".swarm/CHECKPOINT.md": "# Checkpoint\n"
  });

  let calls = 0;
  const failingRename = (src, dest) => {
    calls += 1;
    if (calls === 3) {
      throw Object.assign(new Error("x"), { code: "EIO" });
    }
    fs.renameSync(src, dest);
  };

  const res = archiveRun(root, { now: NOW, renameSync: failingRename });
  assert.deepEqual(Object.keys(res), JSON_KEYS);
  assert.equal(res.ok, false);
  assert.equal(res.destination, null);
  assert.deepEqual(res.moved, []);
  assert.equal(res.reason, "rename failed: inbox.md (EIO)");

  assert.equal(fs.readFileSync(path.join(root, ".swarm/SHARED_MEMORY.md"), "utf8"), CLOSED_MEMORY);
  assert.equal(fs.readFileSync(path.join(root, ".swarm/roles.json"), "utf8"), '{"ok":true}');
  assert.equal(fs.readFileSync(path.join(root, ".swarm/inbox.md"), "utf8"), "inbox\n");
  assert.equal(fs.readFileSync(path.join(root, ".swarm/CHECKPOINT.md"), "utf8"), "# Checkpoint\n");
});

test("TC-05: archive CLI usage error exits 1", () => {
  const stdout = makeStream();
  const stderr = makeStream();
  assert.equal(runCli(["--bogus"], { stdout, stderr }), 1);
  assert.equal(stdout.text(), "");
  assert.match(stderr.text(), /^Usage: archive-run /);
});
