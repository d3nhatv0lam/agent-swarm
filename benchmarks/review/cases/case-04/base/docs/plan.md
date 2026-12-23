# Plan: Add the autonomy setting

## Objective

Let the human set `autonomy` in the config, and let `verifyMerge` use it when a group has no merge policy of its own.

## Acceptance Criteria

- [ ] AC-1 [ADDED] WHEN the config sets autonomy to manual or auto, THE SYSTEM SHALL accept it, and IF it holds any other value, THEN THE SYSTEM SHALL treat the config as invalid.
- [ ] AC-2 [MODIFIED] WHERE the committed spec sets no merge policy for a group, verifyMerge SHALL use the config's autonomy as the policy.
- [ ] AC-3 [MODIFIED] WHERE the committed spec sets a merge policy, or cannot be read from the target branch, verifyMerge SHALL ignore autonomy.
- [ ] AC-4 [MODIFIED] WHEN autonomy is auto, verifyMerge SHALL still refuse protected branches.

## Contracts

- The config accepts the optional key `autonomy`: `"manual"` or `"auto"`, default `"manual"`.
- `verifyMerge` picks the policy in this order:
  1. The spec cannot be read as an object from the target branch → `manual`.
  2. The committed spec sets `groups.<name>.merge` → `auto` when it is exactly `"auto"`, otherwise `manual`.
  3. The committed spec does not set it → the config's `autonomy`, or `manual` when that is missing.
- `manual` means that a human must confirm the merge. `auto` merges without asking.
- People write `spec.json` by hand: `{ "plans": [{ "id", "group" }], "groups": { "<name>": { "merge": "manual" | "auto" } } }`. Nothing else validates it before `verifyMerge`.

## Test Matrix

- TC-01: config with `manual`, `auto` → valid. `"AUTO"`, `""`, `true`, `null` → invalid.
- TC-02: committed merge policy (missing, `manual`, `auto`) × `autonomy` (missing, `manual`, `auto`).
- TC-03: the spec is absent, not JSON, `null` or an array, `autonomy: "auto"` → `manual`.
- TC-04: `autonomy: "auto"` into a protected branch → `E_PUBLISH_BLOCKED`.

## Out of Scope

Prompts, README and CHANGELOG (written in a later plan).
