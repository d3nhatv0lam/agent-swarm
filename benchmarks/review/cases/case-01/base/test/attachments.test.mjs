import assert from "node:assert/strict";
import { test } from "node:test";
import { getAttachment } from "../src/attachments.mjs";
import { ana, ben, makeDb } from "./fixtures.mjs";

test("a member downloads an attachment", () => {
  assert.deepEqual(getAttachment({ db: makeDb(), user: ana, attachmentId: "a-logo" }), { name: "logo.svg", content: "<svg/>" });
});

test("a non-member gets 404", () => {
  assert.throws(() => getAttachment({ db: makeDb(), user: ben, attachmentId: "a-logo" }), { status: 404 });
});
