/**
 * Collects the lessons of the merged plans of a group (docs/specs/2026-12-25-autonomy-full/contracts.md, C-08).
 */
export const LESSONS_FILE = "docs/LESSONS.md";

/** The line of a handover that says why a plan adds no lesson, also as a list item. */
export const NO_LESSONS = /^(?:[-*+]\s+)?Lessons:\s*none\s*(?:—|–|--|-|:)\s*\S/i;

/** Each bullet with its indented lines, as a list of lines. */
function bulletsOf(lines) {
  const bullets = [];
  let current = null;
  for (const line of lines.map((l) => l.trimEnd())) {
    if (/^[-*+]\s+\S/.test(line)) bullets.push((current = [line]));
    else if (/^\s+\S/.test(line)) current?.push(line);
    else if (line) current = null;
  }
  return bullets;
}

function lessonsIn(handover) {
  const lines = handover.split(/\r?\n/);
  const from = lines.findIndex((l) => l.trimEnd() === "## Pitfalls & Lessons");
  if (from === -1) return [];
  const rest = lines.slice(from + 1);
  const end = rest.findIndex((l) => /^##? /.test(l));
  return bulletsOf(end === -1 ? rest : rest.slice(0, end)).filter((b) => !NO_LESSONS.test(b[0]) && (b.length > 1 || !/^\S+\s+none\.?$/i.test(b[0])));
}

const keyOf = ([first, ...more]) => [first.replace(/^\S+\s+/, ""), ...more].join("\n");
const withoutPlan = ([first, ...more]) => [first.replace(/ \u2014 [a-z0-9][a-z0-9.-]*$/, ""), ...more];

/** Adds the lessons of `plans`, `[{ planId, handover }]`, to the end of `text`, each one once. */
export function addLessons(text, plans) {
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  // Both forms: in an older entry, the words after the last dash may belong to the lesson.
  const known = new Set(bulletsOf(text.split(/\r?\n/)).flatMap((b) => [keyOf(b), keyOf(withoutPlan(b))]));
  const added = [];
  for (const { planId, handover } of plans) {
    for (const bullet of lessonsIn(handover)) {
      if (known.has(keyOf(bullet))) continue;
      known.add(keyOf(bullet));
      added.push(`${bullet[0]} \u2014 ${planId}`, ...bullet.slice(1));
    }
  }
  if (added.length === 0) return text;
  const before = text === "" ? `# Lessons${eol}${eol}` : /\n$/.test(text) ? text : `${text}${eol}`;
  return `${before}${added.join(eol)}${eol}`;
}
