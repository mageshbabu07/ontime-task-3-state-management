# Security Specification — ONTIME Student Assignment Tracker

## 1. Data Invariants
1. Global default deny (`match /{document=**}`) rejects all reads and writes on unlisted collections or documents.
2. Verified owner gate (`request.auth != null && request.auth.token.email_verified == true && request.auth.uid == userId`) isolates every student's profile and subcollections (`/users/{userId}` and below).
3. Student profile (`/users/{userId}`): requires exact keys `['uid', 'name', 'email', 'createdAt', 'updatedAt']`, non-whitespace trimmed `name` (1..80 chars), valid email format strictly matching string `request.auth.token.email` (case-insensitive), immutable `uid`/`createdAt`, `request.time` timestamps, no `list`, and no `delete`.
4. Assignments (`/users/{userId}/assignments/{assignmentId}`): require parent `/users/{userId}` to exist on create, exact 10-key schema, immutable `id`/`userId`/`createdAt`, non-whitespace trimmed `subject` (1..80) and `title` (1..120), bounded `description` (0..1000), strict `YYYY-MM-DD` or ISO datetime `dueDate` regex, `priority` in `['low','medium','high']`, `completed` boolean, owner-scoped `list`, and strict `affectedKeys()` allowlist on update.
5. Quick To-Dos (`/users/{userId}/todos/{todoId}`): require parent `/users/{userId}` on create, exact 6-key schema, non-whitespace trimmed `text` (1..160), boolean `completed`, immutable `id`/`userId`/`createdAt`, owner-scoped `list`, and `affectedKeys()` allowlist on update (`['completed', 'updatedAt']` or `['text', 'completed', 'updatedAt']`).
6. Pomodoro Stats (`/users/{userId}/pomodoro/stats`): restricted strictly to `docId == 'stats'`, disallows `list` and `delete`, requires parent `/users/{userId}` on create, enforces valid `YYYY-MM-DD` or empty `lastSessionDate`, enforces session-to-minute consistency (`0` sessions => `0` minutes; `> 0` sessions => `completedSessions <= totalFocusMinutes <= completedSessions * 180`), and enforces monotonic non-decreasing counters on update.
7. Weekly Study Plan (`/users/{userId}/studyPlans/current`): restricted strictly to `docId == 'current'`, disallows `list`, requires parent `/users/{userId}` on create, bounds `summary` (<= 1000 chars) and `days` (<= 7 days, <= 2 tasks per day), and validates every supported day element (`0..6`) and nested task element (`0..1`) with exact key allowlists, non-empty trimmed required strings (`day`, `assignmentTitle`, `subject`, `duration`), and bounded lengths.

## 2. Adversarial Payloads & Access Checks
1. Unauthenticated read/write to `/users/u1/assignments/a1` -> `DENY`.
2. Unverified email token (`email_verified: false`) reading/writing `/users/u1` or any subcollection -> `DENY`.
3. Cross-student read/list/create/update/delete by `u1` on `/users/u2/...` -> `DENY`.
4. Profile email spoofing (`data.email` != `request.auth.token.email`, missing `token.email`) or whitespace-only `name`/`subject`/`title`/`text` -> `DENY`.
5. Identity/ownership spoofing on create (`userId: "u2"` inside `/users/u1/...`) or ownership/role mutation on update (`role: "admin"`, changing `userId`, `id`, or `createdAt`) -> `DENY`.
6. Shadow/unexpected field injection on create or update (`isAdmin: true`, `extraField: 1`) -> `DENY`.
7. Oversized or malformed ID poisoning (`assignmentId` / `todoId` > 128 chars or containing invalid chars) -> `DENY`.
8. Malformed date strings (`dueDate: "tomorrow"`, `dueDate: "2026-99-99"`, `lastSessionDate: "12/15/2026"`) -> `DENY`.
9. Invalid priority enum (`priority: "urgent"`) or wrong field types (`completed: "true"`) -> `DENY`.
10. Pomodoro counter tampering (negative counters, `completedSessions: 0` with `totalFocusMinutes: 50`, or decreasing counters on update) -> `DENY`.
11. Weekly Study Plan abuse (`days.size() > 7`, `tasks.size() > 2`, blank required task strings, extra keys, or malformed types in any index of `days` or nested `tasks`) -> `DENY`.
12. Client-forged timestamps (`createdAt` or `updatedAt` != `request.time`) or orphaned subcollection creation without `/users/{userId}` -> `DENY`.
13. Unauthorized top-level collections (`/assignments`, `/todos`, `/admin`, `/test/connection`, `/users/u1/pomodoro/other`, `/users/u1/studyPlans/other`) -> `DENY`.
