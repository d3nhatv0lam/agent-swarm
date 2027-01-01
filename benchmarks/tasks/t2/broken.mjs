// One plausible mistake per copy of the reference. The hidden tests must fail on every one: [file, text, replacement, ...].
export const BROKEN = {
  "the next 48 hours start when it is noticed": ["src/reservations.mjs", "handOut(db, over.toolId, over.expiresAt)", "handOut(db, over.toolId, now())"],
  "still valid at the exact end": ["src/reservations.mjs", "expires_at <= ?", "expires_at < ?"],
  "a cancelled hold is not handed on": ["src/reservations.mjs", "  handOut(db, toolId, now());\n}", "}"],
  "more copies do not move the list": ["src/tools.mjs", "  handOut(db, id, now());\n", ""],
  "who leaves keeps the reservations": ["src/members.mjs", "  cancelAllOf(db, id);\n", ""],
  "a pick-up does not end the reservation": ["src/loans.mjs", "!fulfil(db, tool.id, member.id) && tool.available < 1", "tool.available < 1 && !isAwaited(db, tool.id)"],
  "the list of tools shows old reservations": ["src/tools.mjs", "(db) => current(db, () => db.prepare(`${SELECT} ORDER BY name, id`).all())", "(db) => db.prepare(`${SELECT} ORDER BY name, id`).all()"],
  "a loan is extended while someone waits": ["src/loans.mjs", '  if (isAwaited(db, loan.toolId)) throw new HttpError(409, "Someone is waiting for this tool.");\n', ""],
  "a repeated request is refused": ["src/reservations.mjs", "  if (repeated) return repeated;\n", ""],
  "two servers take the same copy": ["src/db.mjs", 'db.exec("BEGIN IMMEDIATE");\n  try {\n    const result = work();\n    db.exec("COMMIT");\n    return result;\n  } catch (err) {\n    db.exec("ROLLBACK");\n    throw err;\n  }', "return work();"],
  "the new table is in an old migration": ["src/db.mjs", "ON loans (request_id);`,\n  `CREATE TABLE reservations", "ON loans (request_id);\n  CREATE TABLE reservations"]
};
