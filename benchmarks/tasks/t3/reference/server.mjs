import { createApp } from "./src/app.mjs";
import { openDatabase } from "./src/db.mjs";

if (!process.env.MANAGER_PIN) {
  console.error("Set MANAGER_PIN, the PIN that the manager signs in with.");
  process.exit(1);
}
const server = createApp(openDatabase(process.env.PLANNER_DB ?? "planner.db"), process.env.MANAGER_PIN);
server.listen(Number(process.env.PORT ?? 3000), "127.0.0.1", () => console.log(`Listening on http://127.0.0.1:${server.address().port}`));
