import assert from "node:assert/strict";
import { test } from "node:test";
import { importContacts } from "../src/contacts.mjs";

test("imports aligned, quoted and CRLF files", () => {
  const expected = [{ name: "Ana Lima", email: "ana@example.com", note: 'says "hi", often' }];
  assert.deepEqual(importContacts('name,email,note\nAna Lima , ana@example.com , "says ""hi"", often"\n'), expected);
  assert.deepEqual(importContacts('name,email,note\r\nAna Lima,ana@example.com,"says ""hi"", often"\r\n'), expected);
});

test("refuses a wrong header, a missing field and broken quotes", () => {
  for (const text of ["", "name,mail\n", "name,email,note\nAna,a@example.com\n", 'name,email,note\n"Ana,,\n', 'name,email,note\n"Ana"x,,\n']) {
    assert.throws(() => importContacts(text), SyntaxError, text);
  }
});
