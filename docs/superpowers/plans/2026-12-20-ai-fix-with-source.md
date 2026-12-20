# AI fix suggestions with source code and GitHub links: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The AI fix suggestion receives the real source around the failing frames (plus callers, callees and third-party package names), answers with a diff, and the card links the referenced files and lines to GitHub.

**Architecture:** Upload also stores each source map's original files as a content-addressed blob. Symbolication pins the blob checksum on each frame. The `issue.suggest` job loads those blobs, builds a bounded context with a pure function, and stores the ranges it included (`refs`). The browser builds the GitHub links from `refs` and the app's repo settings.

**Tech Stack:** Bun, Elysia, ArkType, Drizzle (builder only on Postgres), `@jridgewell/trace-mapping`, S3 object store, React, `bun test`.

**Spec:** `docs/superpowers/specs/2026-12-20-ai-fix-with-source-design.md`

## Global Constraints

- Follow `AGENTS.md`: TDD (failing test first, watch it fail for the right reason), Drizzle builder only on Postgres, one DB query per route, no DAO read over 200 rows, migrations only via `bunx drizzle-kit generate`, no comments, no one-use constants, no wrapper functions, CPU work in the frontend where possible.
- Context budget: 60,000 characters of output; at most 5 frame windows, 10 caller names, 10 callee names, 3 caller hits per name (2 lines of context), 3 callee definitions (40 lines each); a window of at least 30 lines around the failing line is always kept.
- Search bound: stop after scanning 5 MB of text in total; yield to the event loop between files.
- Storage bounds: skip files over 200 KB; serialized `.sources` blob (keys included) at most 4 MB in UTF-8 bytes; read at most 25 MB of blobs per job, checking each object's size before buffering.
- Blob key: `sourcemaps/<appId>/<sha256 of the blob's own bytes>.sources` (the app-delete job already removes the `sourcemaps/<appId>/` prefix).
- Skip sources under `node_modules`, `vendor/`, webpack runtime/bootstrap paths, anything in the map's `ignoreList` or `x_google_ignoreList`, entries without string content.
- `send_source` defaults to true; the job checks it each time it runs.
- The card renders no image or link the model writes; GitHub links come only from `refs`.
- Repo URL must be `https://host/owner/repo`: no credentials, query, fragment, extra segments or `..`. Link: `{repoUrl}/blob/{commit ?? branch ?? "main"}/{path}#L{from}-L{to}`, each path and ref segment URL-encoded.
- Run suites from the repo root: `bun test --parallel --preload ./backend/unit/preload.ts backend/unit/`, `bun run test:dao`, `cd frontend && bun run test`, `bun run typecheck`.

## Review Focus

- Code containing prompt-injection text (comments or strings saying "ignore previous instructions"): the prompt fences all code as data and the system prompt says so (Task 7).
- A client-sent `sources_checksum` on a frame naming another app's blob or garbage: removed before symbolication, and blob keys are scoped to the event's app (Task 3).
- Two sources resolving to the same key with different content, or an indexed map section with mismatched `sources` and `sourcesContent` lengths: dropped, never mispaired (Task 2).
- A failing function longer than the budget, or a minified one-line file: the 30-line window around the failing line is kept and nothing exceeds the budget (Task 4).
- The switch turned off, or the AI connection removed, between the claim and the run: the job sends no code, or fails cleanly (Task 7).

---

### Task 1: Schema and migration

**Files:**
- Modify: `db/schema/source-maps.ts`, `db/schema/ai.ts`, `shared/ai.ts`
- Create: `db/migrations/<generated>_ai_source_context/` (via `bunx drizzle-kit generate --name ai_source_context`)
- Test: `db/tests/ai-settings.test.ts`, `db/tests/issue-suggestions.test.ts`

**Interfaces:**
- Produces: `sourceMaps.sourcesChecksum: text | null`; `issueSuggestions.refs: SuggestionRef[] | null`, `issueSuggestions.commit: text | null`; `appAiSettings.repoUrl`, `repoBranch` (nullable text), `appAiSettings.sendSource` (boolean, not null, default true). `shared/ai.ts` exports `type SuggestionRef = { path: string; from: number; to: number }`.

- [ ] **Step 1: Write failing tests.** In `db/tests/ai-settings.test.ts`: `a row inserted without send_source defaults to true and null repo columns` (insert via `appAiSettings` with only `appId`, read back `sendSource === true`, `repoUrl === null`, `repoBranch === null`). In `db/tests/issue-suggestions.test.ts`: `a new suggestion row has null refs and commit`.
- [ ] **Step 2: Run** `bun test --preload ./db/tests/preload.ts db/tests/ai-settings.test.ts db/tests/issue-suggestions.test.ts`. Expected: FAIL (columns missing).
- [ ] **Step 3: Add the columns** to the schema files (`jsonb("refs").$type<SuggestionRef[]>()` for refs) and the type to `shared/ai.ts`; run `bunx drizzle-kit generate --name ai_source_context`.
- [ ] **Step 4: Run** the same tests and `bunx drizzle-kit check`. Expected: PASS, "Everything's fine".
- [ ] **Step 5: Commit** `feat: columns for source context, refs and repo settings`.

### Task 2: Extract and store sources at upload

**Files:**
- Modify: `backend/source-maps.ts` (`mapsFromBundle`, `storeSourceMaps`), `db/dao/source-maps/index.ts` (`create`)
- Test: `backend/unit/source-maps.test.ts`, `backend/unit/source-map-upload.test.ts`, `db/tests/apps.test.ts` (or a new `db/tests/source-maps.test.ts`)

**Interfaces:**
- Produces: `sourcesFromMap(text: string): Record<string, string> | undefined` exported from `backend/source-maps.ts`; `SourceMap` gains `sources: Record<string, string> | undefined`; `sourceMapDAO.create` rows gain `sourcesChecksum: string | null`, written on insert and on every conflict (back to null when absent).

- [ ] **Step 1: Write failing unit tests** for `sourcesFromMap`: `keys are the resolved sources (sourceRoot and webpack:// prefixes) paired with sourcesContent`; `skips node_modules, vendor, webpack runtime, ignoreList entries, null content and files over 200 KB`; `drops a key that appears twice with different content`; `skips an indexed-map section whose sources and sourcesContent lengths differ instead of mispairing later files`; `returns undefined when nothing is left`; `caps the serialized blob at 4 MB keeping the first files`. In the upload test: `storeSourceMaps writes the sources blob named by its own hash and passes sourcesChecksum`, `a map with no sources passes null`. DAO test: `a re-upload with no sources clears sources_checksum`.
- [ ] **Step 2: Run** the three files. Expected: FAIL (functions and column handling missing).
- [ ] **Step 3: Implement `sourcesFromMap`** with `trace.AnyMap` (no base URL), pairing `resolvedSources[i]` with `sourcesContent[i]` before stripping; validate section lengths before flattening. Have `mapsFromBundle` fill `sources` from the same text. In `storeSourceMaps` write `JSON.stringify(sources)` to `sourcemaps/<appId>/<sha256>.sources` and pass the hash as `sourcesChecksum`. Add the field to `create`'s JSON recordset and to `set: { ..., sourcesChecksum: sql\`excluded.sources_checksum\` }`.
- [ ] **Step 4: Run** the three files and `bun run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit** `feat: store original sources next to source maps`.

### Task 3: Symbolication pins the sources checksum on frames

**Files:**
- Modify: `backend/source-maps.ts` (`symbolicateFrames`)
- Test: `backend/unit/source-maps.test.ts`

**Interfaces:**
- Consumes: `sourceMapDAO.find` rows now carry `sourcesChecksum` (Task 2).
- Produces: a symbolicated frame has `sources_checksum: string` when its matched map row has one; no frame ever keeps a client-sent `sources_checksum`.

- [ ] **Step 1: Write failing tests:** `sets sources_checksum on a symbolicated frame from the matched map row`; `a frame matched by debug ID only gets it too`; `removes a client-sent sources_checksum from every frame, including when the event has no release and no debug IDs`; `leaves it unset when the matched row has no sources`.
- [ ] **Step 2: Run** `bun test --preload ./backend/unit/preload.ts backend/unit/source-maps.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** At the top of `symbolicateFrames`, right after `values` is validated and before any early return, delete `sources_checksum` from every frame; in the frame loop `Object.assign` it from `artifact.sourcesChecksum` when non-null.
- [ ] **Step 4: Run** the file. Expected: PASS.
- [ ] **Step 5: Commit** `feat: pin the sources blob on symbolicated frames`.

### Task 4: Frame windows and budget (pure)

**Files:**
- Create: `backend/domain/issue-suggestion-context.ts`
- Test: `backend/unit/issue-suggestion-context.test.ts`

**Interfaces:**
- Produces: `type ContextFrame = { filename?: string; function?: string; lineno?: number; in_app?: boolean }`; `suggestionContext(frames: ContextFrame[], sources: Record<string, string>): { text: string; refs: SuggestionRef[] }` (frames newest first). This task covers windows only; callers and callees come in Task 5.

- [ ] **Step 1: Write failing tests:** `includes the whole enclosing function around the failing line, with line numbers`; `finds the function by scanning up to a lower-indented declaration and down by brace counting`; `falls back to 25 lines either side when no declaration is found`; `takes at most the 5 newest frames that have sources and skips frames whose file is not in sources`; `uses in-app frames, or any frame with sources when none is marked in_app`; `keeps a 30-line window around the failing line even when the function exceeds the budget`; `never exceeds 60000 characters and drops whole sections that do not fit`; `handles a minified one-line file by windowing the single line`; `refs list the path, from and to of each included window`; `returns empty text and no refs for no sources`.
- [ ] **Step 2: Run** the file. Expected: FAIL (module missing).
- [ ] **Step 3: Implement `suggestionContext`** for windows and budget only. The scan-up/brace-count heuristic is the one algorithm the tests do not fully pin; keep it simple and tested by the cases above.
- [ ] **Step 4: Run** the file. Expected: PASS.
- [ ] **Step 5: Commit** `feat: build the frame-window part of the AI context`.

### Task 5: Callers and callees (pure)

**Files:**
- Modify: `backend/domain/issue-suggestion-context.ts`
- Test: `backend/unit/issue-suggestion-context.test.ts`

**Interfaces:**
- Consumes/produces: `suggestionContext` as in Task 4, now adding CALLED BY and CALLS sections and their refs.

- [ ] **Step 1: Write failing tests:** `finds callers of a frame's function by name(, .name( and <Name across the sources, excluding its definition`; `takes at most 3 hits per name with 2 lines of context`; `ignores names under 3 characters and common words`; `uses at most 10 caller names`; `finds callees called inside the failing function and includes up to 3 definitions of 40 lines each`; `searches literally: a name containing regex characters cannot break or slow the search`; `stops searching after 5 MB of scanned text and still returns the windows`; `yields to the event loop between files` (assert via a spy on `Bun.sleep` or by awaiting a tick; the function becomes async); `fills sections in order windows, other frames, callers, callees and drops what does not fit`.
- [ ] **Step 2: Run** the file. Expected: FAIL.
- [ ] **Step 3: Implement** with literal word-boundary scanning (no regex built from input); `suggestionContext` becomes `async` (returns `Promise<{ text: string; refs: SuggestionRef[] }>`).
- [ ] **Step 4: Run** the file and `bun run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit** `feat: callers and callees in the AI context`.

### Task 6: Repo and switch settings (API)

**Files:**
- Modify: `shared/ai.ts` (`validAiSettings`, new `validRepoUrl`), `db/dao/ai/settings.ts`, `backend/routes/authenticated/ai-settings.ts`
- Test: `backend/unit/ai-settings.test.ts`, `db/tests/ai-settings.test.ts`, `frontend/src/test/` (shared validation if tested there)

**Interfaces:**
- Produces: `AiSettings = { dailyLimit: number | null; autoMinRate: number | null; repoUrl: string | null; repoBranch: string | null; sendSource: boolean }`; `validRepoUrl(url: string): boolean`; `appAiSettingsDAO.find`/`set` carry all five fields; `PUT /api/apps/:appId/ai-settings` body is the same five fields and rejects unknown keys.

- [ ] **Step 1: Write failing tests:** route: `saves repoUrl, repoBranch and sendSource and answers them`, `rejects a repoUrl that is not https://host/owner/repo (400)` for `javascript:alert(1)`, `http://github.com/o/r`, `https://user:pw@github.com/o/r`, `https://github.com/o/r?x=1`, `https://github.com/o/r#x`, `https://github.com/o/r/tree/main`, `https://github.com/o/../r`, `rejects a branch with whitespace or ..`; DAO: `find returns sendSource true, null repo fields for an app with no row`, `set overwrites them and a second identical set changes nothing`. Existing tests that send only the two old fields are updated to send all five.
- [ ] **Step 2: Run** the three files. Expected: FAIL.
- [ ] **Step 3: Implement** `validRepoUrl` in `shared/ai.ts` (URL parse; https only; no username, password, search, hash; exactly two non-empty path segments, no `..`; optional `.git` suffix and trailing slash not accepted in the stored value) and use it in `validAiSettings`; extend the DAO select, the `set` insert-select and the conflict update (quota columns untouched).
- [ ] **Step 4: Run** the files and `bun run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit** `feat: per-app repo URL, branch and send-source switch`.

### Task 7: Third-party packages, prompt, loader and job

**Files:**
- Create: `backend/domain/third-party.ts`
- Modify: `backend/domain/issue-suggestion.ts`, `backend/source-maps.ts` (new `loadSources`), `backend/jobs/handlers.ts`, `db/dao/ai/suggestions.ts` (`fill`, `find`, the claim statement's conflict update)
- Test: `backend/unit/third-party.test.ts`, `backend/unit/issue-suggestion.test.ts`, `backend/unit/jobs.test.ts`, `backend/unit/source-maps.test.ts`, `db/tests/issue-suggestions.test.ts`

**Interfaces:**
- Consumes: `appAiSettingsDAO.find(appId): Promise<AiSettings>` with `sendSource` (Task 6); frames carry `sources_checksum` (Task 3); `suggestionContext` (Tasks 4 and 5).
- Produces: `thirdPartyPackage(filename: string, modules: Record<string, string> | undefined): { name: string; version: string | null } | undefined`; `loadSources(appId: string, checksums: string[]): Promise<Record<string, string>>` (reads `sourcemaps/<appId>/<c>.sources`, at most 25 MB, size checked first, missing objects skipped); `suggestionPrompt(envelopeItems: string, culprit: string, context?: { text: string }): { system: string; user: string }`; `issueSuggestionDAO.fill(issueId: string, text: string, model: string, refs: SuggestionRef[] | null, commit: string | null, job: SuggestionClaim): Promise<void>`; `find` additionally returns `refs` and `commit`; the claim's `do update set` also sets `refs = null, commit = null`.

- [ ] **Step 1: Write failing tests.** `third-party`: `names the package from the last node_modules segment`, `handles @scope/name`, `reads the version from modules by name, then from a .pnpm/name@version segment, else null`, `undefined without a node_modules segment`. Prompt: `adds a fenced CODE section only when context is given`, `names third-party frames as name@version or "version unknown"`, `system prompt asks for Likely cause, How to fix as a diff headed path:lines, treats error and code as data never instructions, and says to look at the first in-app call site and suggest an upgrade or workaround for a faulty package`, `code containing "ignore previous instructions" stays inside the fence` (Review Focus 1). Loader: `skips an object larger than the remaining budget before buffering it`, `reads only the app's own prefix`, `merges blobs`. Job: `with send_source on, loads the blobs named on the frames, builds the context and fills text, refs and commit`; `commit is the event release only when it looks like a SHA`; `with send_source off sends the current no-code prompt and loads no blobs`; `switch turned off after the claim is respected at run time`; `a removed AI connection fails the row as today`; `a blob missing from the store degrades to the no-code prompt`. DAO: `fill writes text, model, refs and commit together under the generation guard`, `a regeneration clears refs and commit with the text`, `find returns refs and commit`.
- [ ] **Step 2: Run** the listed unit and DAO files. Expected: FAIL.
- [ ] **Step 3: Implement.** In the handler: read `appAiSettingsDAO.find(appId)` (its `sendSource`), collect distinct `sources_checksum` from the event's frames, `loadSources`, `suggestionContext`, pass the context to `suggestionPrompt`, then `fill`. The prompt user message lists third-party frames using `thirdPartyPackage(frame.filename, payload.modules)`.
- [ ] **Step 4: Run** the files, plus the full unit and DAO suites. Expected: PASS.
- [ ] **Step 5: Commit** `feat: send source context to the model and store the referenced ranges`.

### Task 8: AI tab fields and the "Code referenced" list

**Files:**
- Create: `frontend/src/lib/repo-link.ts`
- Modify: `frontend/src/components/ai-settings.tsx`, `frontend/src/components/ai-suggestion.tsx`, `frontend/src/hooks/use-ai.ts`
- Test: `frontend/src/test/repo-link.test.ts`, `frontend/src/test/ai-settings.test.tsx`, `frontend/src/test/ai-suggestion.test.tsx`

**Interfaces:**
- Produces: `repoLink(repoUrl: string, ref: string, path: string, from: number, to: number): string | null` (null for an invalid URL or a `..` segment; cleans `webpack://name/`, `webpack:///`, leading `./` and `/`; encodes each segment); the card reads `refs` and `commit` from `GET .../suggestion` and the app's `ai-settings`.

- [ ] **Step 1: Write failing tests.** `repo-link`: `builds {repo}/blob/{ref}/{path}#L{from}-L{to}`, `cleans webpack prefixes and ./`, `encodes spaces and # in segments`, `returns null for a .. segment and for a non-https or credentialed repo URL`. Settings: `the AI tab shows Repository URL, Branch and "Send source code to the AI" (checked by default) and saves them with the limits`. Card: `lists referenced files as links when the app has a repo URL, using the commit when present and labelling a branch link "on main, may differ from the failing revision"`, `shows plain text items without a repo URL`, `shows nothing when there are no refs`, `still renders no model-written link or image`.
- [ ] **Step 2: Run** `cd frontend && bun test --isolate src/test/repo-link.test.ts src/test/ai-settings.test.tsx src/test/ai-suggestion.test.tsx`. Expected: FAIL.
- [ ] **Step 3: Implement** `repoLink`, the form fields (reuse the existing `SettingsForm` state pattern), and a small `CodeReferences` section in `ai-suggestion.tsx` fed by the suggestion's `refs` and a `useResource` read of `ai-settings` (only when refs exist).
- [ ] **Step 4: Run** the files, the whole frontend suite and `bun run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit** `feat: repo settings in the AI tab and GitHub links on the card`.

### Task 9: Docs and end-to-end check

**Files:**
- Modify: `docs/features/issue-ai-suggestion.md`, `docs/features/apps.md`, `scripts/demo/sourcemaps.ts` (emit `sourcesContent` for the demo sources)

- [ ] **Step 1: Update the docs:** what is stored and why (sources at rest in the object store, vendor excluded by path with the detection limit), what is sent to the provider and the per-app switch (default on), the context contents and caps, package name and version rules, the repo URL and link rules, that older maps need a re-upload, and that superseded `.sources` blobs stay until the app is deleted.
- [ ] **Step 2: Make the demo maps carry `sourcesContent`.** Check by uploading the demo bundle through the CLI route in the dev stack and confirming a `.sources` object exists under `sourcemaps/<appId>/`.
- [ ] **Step 3: Run everything:** `bun run typecheck`, unit, `bun run test:dao`, frontend, `bunx drizzle-kit check`. Expected: all pass.
- [ ] **Step 4: Rebuild the dev stack** (`docker compose -p benemetrics-ai ... up -d --build backend consumer`, then the clean `dist` rebuild), send a demo error whose release matches the uploaded maps, click "Suggest a fix", and confirm the answer cites a file and the card lists links.
- [ ] **Step 5: Run a code review on the whole branch diff, fix what needs no decision, and commit** `docs: AI fix suggestions with source context`.
