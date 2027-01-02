Product decisions, for questions that come up:

- At the exact time `expiresAt` the reservation is over.
- The 48 hours count from the moment when the copy became free, also if no request comes in at that moment. So a list can move on by several members during a quiet weekend, each with their own 48 hours.
- A member can have one reservation per tool that is `waiting` or `ready`. A second one is refused with 409. So is a reservation for a tool that the member has at home. After a reservation is over, a new one is possible; it goes to the end of the list.
- The limit of 3 tools at home does not count for reserving, only for borrowing. A refused pick-up does not change the reservation.
- A reservation that is `fulfilled`, `expired` or `cancelled` keeps its last `expiresAt`. It cannot be cancelled any more: 409.
- `available` of a tool does not count copies that are put aside. Copies that are put aside are in use, as far as `PATCH /tools/:id` is concerned.
- Whoever leaves the library (`DELETE /members/:id`) gives up their reservations; they become `cancelled`.
- `requestId` works as for loans: the same reservation as answer, in its current state, with 201.
- `GET /reservations` without `toolId` and `memberId` is refused with 400. An unknown tool or member is refused with 404, as for loans.
- No notifications.
- No new dependencies.
