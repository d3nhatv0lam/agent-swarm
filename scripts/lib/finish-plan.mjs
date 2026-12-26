/** What `d3n-swarm finish` decides and says, from plain data. Nothing here reads a file or starts a process. */
import path from "node:path";

const MAX_ITEMS = 50;
const MAX_ITEM = 300;
const MAX_TITLE = 200;
const MAX_BODY = 60_000; // GitHub takes 65536

/** Call it before a text is shortened, or half a login could stay. */
export const withoutLogins = (text) => String(text).replace(/\/\/[^/\s]+@/g, "//");

/** Titles, file names and reasons come from agents: one line, without control characters or the login in a URL. */
export const printable = (text) => withoutLogins(text).replace(/[\p{C}\p{Z}]+/gu, " ").trim();

const startsGit = ([program]) => ["git", "git.exe"].includes(path.basename(program).toLowerCase()); // as runArgv refuses it

/**
 * How far `finish` may go, and why not as far as the config says (contracts.md, C-10).
 * @param {{ wanted: string, publishMode?: string, allClosed: boolean, guardedFiles: string[], unknownCommits: string[],
 *   configChanged: boolean, fastForwarded?: boolean, checks: string[], release: string[][], singlePlan: boolean, confirmed: boolean }} facts
 */
export function decideLevel(facts) {
  const { wanted } = facts;
  if (wanted === "draft-pr") return { level: wanted, lowered: [] };
  const lowered = [
    facts.publishMode !== "allow" && "publish-mode",
    !facts.allClosed && "not-all-closed",
    ...facts.guardedFiles.map((f) => `guarded-files: ${f}`),
    ...facts.unknownCommits.map((c) => `unknown-commit: ${c}`),
    facts.configChanged && "config-changed",
    facts.fastForwarded && "fast-forwarded",
    facts.checks.length === 0 && "no-checks",
    wanted === "release" && facts.release.some(startsGit) && "release-git",
    facts.singlePlan && "single-plan",
    !facts.confirmed && "no-confirmation"
  ].filter(Boolean);
  const noCommands = wanted === "release" && facts.release.length === 0;
  const level = lowered.length > 0 ? "draft-pr" : noCommands ? "merge" : wanted;
  return { level, lowered: noCommands ? [...lowered, "no-release-commands"] : lowered };
}

/** As a code span, so that it cannot change the structure of the body, close an issue or mention anyone. */
function code(text) {
  const line = printable(text).replaceAll("`", "'");
  return `\`${line.length > MAX_ITEM ? `${line.slice(0, MAX_ITEM)}...` : line || "(empty)"}\``;
}

const section = (title, lines) =>
  lines.length === 0 ? [] : ["", `## ${title}`, "", ...lines.slice(0, MAX_ITEMS).map((l) => `- ${l}`), ...(lines.length > MAX_ITEMS ? [`- and ${lines.length - MAX_ITEMS} more`] : [])];

function parkedLine({ id, reason, branch, escalated }) {
  const work = branch ? `Its unfinished work is in the local branch ${code(branch)}, which is not pushed.` : "It was never started.";
  return `${code(id)}: ${code(reason)}. ${work}${escalated ? ` It was escalated before: ${code(escalated)}.` : ""}`;
}

/**
 * Title and body of the PR, which always describe the whole branch.
 * `plans`: `{ id, title, outcome: "closed" | "parked" | "blocked" | "open", reason, branch, escalated }`.
 */
export function prText({ title, plans, amendments, guardedFiles, unknownCommits, configChanged, commit }) {
  const of = (outcome) => plans.filter((p) => p.outcome === outcome);
  const body = [
    "Made by `d3n-swarm finish` after a hands-off run (`autonomy: full`): no human watched the work.",
    "",
    `Final test: passed on commit ${commit}.`,
    ...section("Closed plans", of("closed").map((p) => `${code(p.id)}: ${code(p.title)}`)),
    ...section("Parked plans", of("parked").map(parkedLine)),
    ...section("Blocked by a parked plan", of("blocked").map((p) => `${code(p.id)}: ${code(p.title)}`)),
    ...section("Not done yet", of("open").map((p) => `${code(p.id)}: ${code(p.title)}`)),
    ...section("Amendments that were accepted during the work", amendments.map((a) => `${code(a.planId)}: ${code(a.reason)}`)),
    ...section("Guarded files that changed", guardedFiles.map(code)),
    ...section("Commits that no approval covers", unknownCommits),
    ...(configChanged ? ["", "The config of the swarm differs from the approved one."] : [])
  ].join("\n");
  return { title: `${plans.every((p) => p.outcome === "closed") ? "" : "[incomplete] "}${printable(title).slice(0, MAX_TITLE)}`, body: `${body.slice(0, MAX_BODY)}\n` };
}

/** What a human is asked to allow. `merged` is the merge commit when a human has merged the PR already. */
export function questionText({ level, lowered, branch, commit, base, url, merged, mergeMethod, checks, release }) {
  const green = [`  wait until these checks are green for ${commit}:`, ...checks.map((name) => `    ${name}`)];
  return [
    ...(merged
      ? [`The PR ${url} is already merged into ${base} as ${merged}.`, "finish will:", ...green]
      : [
          `finish will run the final test on ${branch} at ${commit}. If it passes, finish will:`,
          `  push ${branch} to origin, and ${url ? `update the draft PR ${url}` : "open a draft PR"} into ${base}`,
          ...green,
          `  mark the PR ready and merge it into ${base} (${mergeMethod})`
        ]),
    ...(level === "release" ? ["  run these release commands once, in this order, at the merge commit:", ...release.map((argv) => `    ${JSON.stringify(argv)}`)] : []),
    ...(lowered.includes("no-release-commands") ? ["Nothing is released, because finish.release is empty."] : [])
  ]
    .map((line) => line.replace(/[\p{C}\p{Zl}\p{Zp}]+/gu, " "))
    .join("\n");
}
