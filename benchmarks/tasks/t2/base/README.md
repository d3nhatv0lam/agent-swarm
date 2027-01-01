# Tool library

The server behind the tool library of our neighbourhood. Members borrow tools; a tool can have more than one copy.

```bash
npm start        # needs Node 24, no packages
npm test
```

| Variable | Meaning |
|---|---|
| `PORT` | Port, 3000 by default; 0 takes a free one |
| `LIBRARY_DB` | The SQLite file, `library.db` by default. It is created or brought up to date at the start |
| `LIBRARY_NOW_FILE` | For tests: a file with the current time, read again for every request |

We run two of these servers on the same file, behind a proxy, and restart both at the same time after an update. Any request can go to either one.

## Requests

Bodies and answers are JSON. A refused request gets `{ "error": "..." }` and changes nothing: 400 for wrong input, 404 for something that does not exist, 409 for something that is not possible now. Times are in UTC, like `2026-03-02T09:00:00.000Z`.

| Request | Answer |
|---|---|
| `POST /members` `{ name }` | 201, the member: `{ id, name }` |
| `GET /members/:id` | 200, the member |
| `DELETE /members/:id` | 200, the member has left. 409 while they have tools at home |
| `POST /tools` `{ name, copies }` | 201, the tool: `{ id, name, copies, available }`. `copies` is 1 if left out |
| `GET /tools`, `GET /tools/:id` | 200. `available` is the number of copies that can be borrowed now |
| `PATCH /tools/:id` `{ copies }` | 200, the tool. 409 for fewer copies than are in use |
| `POST /loans` `{ toolId, memberId, requestId }` | 201, the loan: `{ id, toolId, memberId, dueAt, returnedAt }`, for 14 days. A member can have 3 tools at home |
| `GET /loans?memberId=` | 200, all loans of a member |
| `POST /loans/:id/return` | 200, the loan |
| `POST /loans/:id/extend` | 200, the loan, due 7 days later |

The phones of our members often lose the connection and then send a `POST /loans` again, with the same `requestId`. Such a repeated request borrows nothing again, and gets the same loan as answer. `requestId` can be left out.
