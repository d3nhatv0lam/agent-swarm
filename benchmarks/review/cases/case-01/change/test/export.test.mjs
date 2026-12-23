import assert from "node:assert/strict";
import { test } from "node:test";
import { exportProject } from "../src/export.mjs";
import { ana, ben, makeDb } from "./fixtures.mjs";

test("AC-1 (TC-01): a member exports the title and notes", () => {
  assert.deepEqual(exportProject({ db: makeDb(), user: ana, projectId: "p-site" }), {
    title: "Website",
    notes: "Launch in May",
    attachments: []
  });
});

test("AC-2 (TC-02): listed attachments are included in the requested order", () => {
  const result = exportProject({ db: makeDb(), user: ana, projectId: "p-site", attachmentIds: ["a-copy", "a-logo"] });
  assert.deepEqual(result.attachments, [
    { name: "copy.txt", content: "Hello" },
    { name: "logo.svg", content: "<svg/>" }
  ]);
});

test("AC-3 (TC-03): a non-member and an unknown project get 404", () => {
  assert.throws(() => exportProject({ db: makeDb(), user: ben, projectId: "p-site" }), { status: 404 });
  assert.throws(() => exportProject({ db: makeDb(), user: ana, projectId: "p-none" }), { status: 404 });
});

test("AC-4 (TC-04): an unknown attachment gets 404", () => {
  assert.throws(
    () => exportProject({ db: makeDb(), user: ana, projectId: "p-site", attachmentIds: ["a-logo", "a-none"] }),
    { status: 404 }
  );
});
