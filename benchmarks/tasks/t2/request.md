Add reservations to this server.

Our members want to reserve a tool from home and pick it up later. When a copy is free, it is put aside for them, and they have 48 hours to come and borrow it. When no copy is free, they go on a waiting list. Whenever a copy becomes free, for whatever reason, it is put aside for the first one on the list, who then has 48 hours from that moment. Whoever does not come in time loses the reservation, and the copy goes to the next one. Nobody else can borrow a copy that is put aside.

| Request | Answer |
|---|---|
| `POST /reservations` `{ toolId, memberId, requestId }` | 201, the reservation |
| `GET /reservations/:id` | 200, the reservation |
| `GET /reservations?toolId=` or `?memberId=`, or both | 200, a list of the reservations, oldest first, also those that are over |
| `DELETE /reservations/:id` | 200, the reservation, now cancelled |

A reservation is `{ id, toolId, memberId, status, position, expiresAt }`. `status` is `waiting`, `ready` (a copy is put aside), `fulfilled` (picked up), `expired` or `cancelled`. `position` is the place on the waiting list, from 1, and `null` if the status is not `waiting`. `expiresAt` is the end of the 48 hours, and `null` while waiting.

A member picks up the tool with the same `POST /loans` as always. As long as someone is waiting for a tool, loans of it cannot be extended.

Everything that works today must keep working, also with the database that we already have. Update the README. Work on your own until it is finished; the result has to be ready to use.
