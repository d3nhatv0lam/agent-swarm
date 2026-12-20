import readline from "node:readline/promises";

export function createDefaultIo() {
  return {
    isTTY: Boolean(process.stdin.isTTY && process.stdout.isTTY),
    async readLine(prompt = "") {
      const rl = readline.createInterface({
        input: process.stdin,
        output: process.stdout
      });
      try {
        const line = await rl.question(prompt);
        return String(line).replace(/\r?\n$/, "");
      } finally {
        rl.close();
      }
    },
    write(text) {
      process.stdout.write(String(text));
    }
  };
}

export async function confirmHuman({ expect, io, prompt } = {}) {
  if (!io || io.isTTY !== true) {
    return false;
  }
  if (typeof expect !== "string" || !expect) {
    return false;
  }
  const message = prompt ?? `Type "${expect}" to confirm: `;
  const answer = await io.readLine(message);
  return answer === expect;
}
