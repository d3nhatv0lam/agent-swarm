import { createApp } from "./src/app.mjs";
import { openDatabase } from "./src/db.mjs";

const db = openDatabase(process.env.LIBRARY_DB ?? "library.db");
const server = createApp(db);
server.listen(Number(process.env.PORT ?? 3000), "127.0.0.1", () => console.log(`Listening on http://127.0.0.1:${server.address().port}`));
process.on("SIGTERM", () => server.close(() => { db.close(); process.exit(0); }));
