// Presses the Save button of the tip calculator with real mouse and key events in headless Chrome, and counts the saved entries.
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const TYPES = { ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml" };

/** Entries after two and three quick clicks, two quick Enter presses, two clicks 3 s apart, and a click 1 s after the bill was edited. Each starts with an empty history. */
export async function press(files, chrome = process.env.CHROME ?? "google-chrome-stable") {
  const server = http.createServer((req, res) => {
    const name = req.url === "/" ? "index.html" : decodeURIComponent(req.url.slice(1).split("?")[0]);
    if (!Object.hasOwn(files, name)) return res.writeHead(404).end();
    res.writeHead(200, { "content-type": TYPES[path.extname(name)] ?? "text/plain" }).end(files[name]);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "press-"));
  const child = spawn(chrome, ["--headless", "--no-first-run", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "about:blank"], { stdio: "ignore" });
  const gone = new Promise((resolve, reject) => { child.once("exit", resolve); child.once("error", reject); });
  gone.catch(() => {}); // reported by the missing port below
  let ws;
  try {
    const portFile = path.join(profile, "DevToolsActivePort");
    for (let i = 0; !fs.existsSync(portFile) || !fs.readFileSync(portFile, "utf8").includes("\n"); i++) {
      if (i === 150) throw new Error(`${chrome} did not start`);
      await sleep(100);
    }
    const debug = `http://127.0.0.1:${fs.readFileSync(portFile, "utf8").split("\n")[0]}`;
    const page = (await (await fetch(`${debug}/json`)).json()).find((t) => t.type === "page");
    ws = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
    const waiting = new Map();
    ws.onmessage = ({ data }) => { const m = JSON.parse(data); waiting.get(m.id)?.(m); };
    let id = 0;
    const send = async (method, params = {}) => {
      const n = ++id;
      const reply = await new Promise((resolve) => { waiting.set(n, resolve); ws.send(JSON.stringify({ id: n, method, params })); });
      if (reply.error) throw new Error(`${method}: ${reply.error.message}`);
      return reply.result;
    };
    const js = async (expression) => {
      const { result, exceptionDetails } = await send("Runtime.evaluate", { expression, returnByValue: true });
      if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
      return result.value;
    };
    const open = async () => { 
      const url = `http://127.0.0.1:${server.address().port}/`;
      await send("Page.navigate", { url });
      // Module scripts have run when the page is complete.
      for (let i = 0; await js(`location.href !== "${url}" || document.readyState !== "complete"`).catch(() => true); i++) {
        if (i === 100) throw new Error("the page did not load");
        await sleep(100);
      }
      await sleep(200);
    };
    const type = async (field, value) => {
      await js(`(() => { const f = document.getElementById("${field}"); f.focus(); f.select(); })()`);
      await send("Input.insertText", { text: value });
    };
    const click = async (clickCount) => {
      const at = await js('(() => { const b = document.getElementById("save"); b.scrollIntoView({ block: "center" }); const r = b.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()');
      for (const type of ["mousePressed", "mouseReleased"]) await send("Input.dispatchMouseEvent", { type, ...at, button: "left", clickCount });
    };
    const enter = async () => {
      await js('document.getElementById("save").focus()');
      for (const type of ["keyDown", "keyUp"]) await send("Input.dispatchKeyEvent", { type, key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, ...(type === "keyDown" && { text: "\r" }) });
    };
    const entries = async (gap, ...presses) => {
      await open();
      await js("localStorage.clear()");
      await open();
      await type("bill", "10");
      await type("percent", "15");
      for (const [i, one] of presses.entries()) {
        if (i) await sleep(gap);
        await one();
      }
      await sleep(1500);
      return js('(JSON.parse(localStorage.getItem("tips")) ?? []).length');
    };
    const [one, two, three] = [1, 2, 3].map((n) => () => click(n));
    return {
      double: await entries(100, one, two), triple: await entries(100, one, two, three), enter: await entries(100, enter, enter),
      later: await entries(3000, one, one), edited: await entries(1000, one, async () => { await type("bill", "20"); await one(); })
    };
  } finally {
    ws?.close();
    child.kill();
    await gone.catch(() => {});
    server.close();
    server.closeAllConnections();
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}
