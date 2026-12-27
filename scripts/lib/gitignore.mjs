/** True when a line is a rule for the root `.swarm`, plain or negated. A comment never matches. */
export function hasSwarmRule(text) {
  return text.split(/\r?\n/).some((line) => /^!?(?:\*\*\/|\/)?\.swarm(?:\*|\/.*)?$/.test(line.trim()));
}
