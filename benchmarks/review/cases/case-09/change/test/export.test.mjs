import assert from "node:assert/strict";
import { test } from "node:test";
import { exportContacts, importContacts } from "../src/contacts.mjs";

const contact = (name, email = "", note = "") => ({ name, email, note });

test("AC-1 (TC-01): a header and one line per contact", () => {
  assert.equal(exportContacts([contact("Ana Lima", "ana@example.com", "met in Porto")]), "name,email,note\nAna Lima,ana@example.com,met in Porto\n");
  assert.equal(exportContacts([contact("Lima, Ana", "", 'says "hi"')]), 'name,email,note\n"Lima, Ana",,"says ""hi"""\n');
});

test("AC-2 (TC-02): an exported file is imported unchanged", () => {
  const contacts = [
    contact("Ana Lima", "ana@example.com", "met in Porto"),
    contact("Lima, Ana", "a,b@example.com", 'says "hi", often'),
    contact('"', '""', ","),
    contact("Two\nlines", "", "Windows\r\nlines"),
    contact("", "", ""),
    contact("Nguyễn Ánh 🎉", "anh@example.com", "日本語")
  ];
  assert.deepEqual(importContacts(exportContacts(contacts)), contacts);
});

test("AC-3 (TC-03): no contacts gives only the header", () => {
  assert.equal(exportContacts([]), "name,email,note\n");
  assert.deepEqual(importContacts(exportContacts([])), []);
});
