# Plan: Report files that several plans change

## Objective

`dryRun` reports text conflicts between plans. Two plans can also change the same file without a conflict, and then nobody has looked at the combination. Report the files of every plan and the files that plans share.

## Acceptance Criteria

- [ ] AC-1 [ADDED] dryRun SHALL return the files of every plan as `filesByPlan`.
- [ ] AC-2 [ADDED] WHEN more than one plan has the same file, dryRun SHALL report that file and these plans in `overlaps`.
- [ ] AC-3 [MODIFIED] dryRun SHALL return `clean: true` only when there is no conflict and no overlap.
- [ ] AC-4 [MODIFIED] dryRun SHALL report conflicts as before and change nothing.

## Contracts

- `dryRun({ repo, into, plans })`, with `plans: [{ id, branch }]`, returns `{ clean, conflicts, filesByPlan, overlaps }`. Every `id` is unique.
- `conflicts: [{ id, paths }]`, in the order of `plans`. The plans are merged one after the other; one with a conflict is reported and left out of the later merges.
- `filesByPlan: { <id>: [paths] }`. The files of a plan are those that its branch adds, edits, deletes or renames since its merge base with `into`. A renamed file counts with both names, the old and the new one. A plan without commits has an empty list.
- `overlaps: [{ path, plans }]`, one entry for each file that two or more plans have, with the ids of these plans.
- Paths are as on disk, relative to the repository. The lists of paths, `overlaps` (by path) and its `plans` are sorted.
- `into` and `branch` are names of local branches. A missing one → `E_BAD_BASE`. A tag with the same name does not count.
- dryRun moves no ref and touches no file. When git itself cannot answer, it throws `E_GIT`.

## Test Matrix

- TC-01: plans with different files → `clean: true`, no overlaps.
- TC-02: `filesByPlan` over several commits, while the target moves on; a plan without commits.
- TC-03: two plans that change the same file, with and without a conflict → an overlap, `clean: false`.
- TC-04: a conflict with the target only → a conflict and no overlap.
- TC-05: three plans in another order → sorted output.

## Out of Scope

Merging the plans; deciding which plan goes first; branches with several merge bases.
