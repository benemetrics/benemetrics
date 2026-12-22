# AGENTS.md

## Working style

- Always check the feature docs in `docs/features/` before working on a feature. The code is the source of truth: it is what runs. The docs can lag behind it; they describe what a feature does and does not do, and explain why. When they disagree, trust the code and fix the doc.
- Always use Graphify to support decisions, especially when searching or exploring the codebase. Prefer querying the existing graph before broad grepping.
- Keep code minimal and simple.
- Always check the code you add and ask: if it can be written in one or two lines, why write ten?
- Use TypeScript types and interfaces to remove runtime type checks. The compiler already does that, so do not duplicate it with `typeof`, `Array.isArray` or optional-chaining guards on values the types guarantee. Runtime checks belong only at the boundary, where untrusted input enters.
- Do not add constants used only once; inline them.
- Do not add wrapper functions that only call one other function; call the target directly from the start.
- Avoid unnecessary complexity and speculative abstractions.
- Never read and then write based on what was read (check-then-act). Another request can change the row between the two queries. Fold the check into the write itself: scope the `WHERE` (for example `id` and `app_id`) and treat no returned row as 404, use `ON CONFLICT`, a conditional `UPDATE`, or `RETURNING old.*`. When a read is unavoidable, lock the row (`FOR UPDATE`) in the same transaction as the write.
- One database query per route. Do not issue several queries in one request; fold them into one statement (joins, CTEs, `RETURNING`) or serve the lookup from the cache.
- When a page needs only a few HTTP requests, keep them as separate requests to their own routes; do not merge them into one endpoint just to save a round trip. (The one-query rule is about the database calls inside a route, not about how many routes a page calls.)
- Plain endpoints only: each route serves one resource or collection (`GET /api/projects`, `GET /api/projects/:id`, `GET /api/projects/:id/apps`). No aggregate endpoints that bundle several resources or data sources for one page (`/overview`, `/dashboard`, `/summary`). The page calls each route on its own and shows an inline loader for each piece while it loads. Separate requests can be served by different read replicas, so they spread the load, and one slow or failed piece does not hold back the rest.
- No uncapped database calls. Every DAO read has a built-in limit of at most 200 rows (`MAX_LIMIT`); no DAO returns an unbounded result. A caller that needs every row streams them: it walks the pages with a cursor and handles each page as it arrives.
- Redis is never the source of truth; it is only a cache in front of the database. Every cached tree has a root with a version counter (`<root>:v`) and its values live at `<root>:<version>:<field>`. Read with `cached()` (the version, then the values: two round trips), always `SET` on load (no `NX`) with a 300s TTL, and after a commit call `forget(root)` to bump the version; never `DEL` values. A miss always falls back to the database and is never stored, so callers cannot fill Redis with arbitrary keys. Valkey must run with `maxmemory-policy noeviction` (the default): an evicted version counter restarts and could expose old values.
- No local flags or in-flight maps to check whether a promise is already running (no `let running: Promise | undefined`, no `Map<key, Promise>` single-flight). Let concurrent calls run.
- Always look for alternative architectural solutions that would simplify the design. Do not implement an architectural change without my approval.
- Always check for dead code, and for code that does not belong in that file or feature.
- Never prompt for approval to remove dead code. Remove it and always state exactly what was removed.
- Always reason about every piece of code and justify to yourself why it exists and where it belongs.
- Always use TDD: start every feature, bug fix or behavior change with a failing test, watch it fail for the expected reason, then write the minimal code that makes it pass.
- Always run a code review on finished work. Fix every finding that does not need my input; bring me only the ones that need a decision.
- Do not run the e2e suite on every change. Run the backend unit/integration tests for fast feedback; reserve e2e for large refactors.
- Test each piece in the lowest layer that can show it: route logic and validation in `backend/unit/`, queries in `db/tests/`, and only flows that cross services in `backend/tests/`.
- No handwritten SQL, except to query ClickHouse (it has no builder, so `chQuery(raw(...))` is fine there). Every Postgres query is built with the Drizzle builder: CTEs with `$with`, `insert().select()`, `onConflictDoUpdate`, `returning`, joins. Never ``db.execute(sql`...`)`` and never a statement, clause or subquery written in a ``sql`` template. A ``sql`` template is for one scalar expression the builder has no helper for (a cast, a function call such as `now()`), nothing more. Existing raw SQL is not precedent.
- Create database migrations with `bunx drizzle-kit generate`; do not hand-write migration files.
- Do CPU work on the frontend whenever possible: parsing, formatting, validation, query construction and other client-side concerns. The backend should own data access, authorization, business invariants and SQL. Do not spend server CPU on work the client can do.
- Every API response except POST must be idempotent: repeating a request returns the same success status. POST creates something new on every call, so it is the exception. A delete of something already gone still returns 200, not 404.
- Let the HTTP status code carry success or failure. Do not return `{ success: true }` or similar flags in the body; a delete returns 200 with no body.
