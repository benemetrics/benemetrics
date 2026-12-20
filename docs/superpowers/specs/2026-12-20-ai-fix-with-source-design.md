# AI fix suggestions with source code and GitHub links

## Intent

Today the AI suggestion card only sees function names and line numbers, so its
advice is generic. Source maps are already uploaded for every app; their
`sourcesContent` (the original code) is stripped on upload. We want the AI to
see the code around the failing frames, and how it is called and what it calls,
so it can propose a concrete diff. The card should link each cited file and
line range to GitHub.

## Goals

- The AI receives the real source of the failing frames' functions, their
  callers and their callees, within a fixed budget.
- The suggestion is a short Markdown answer with a diff naming file and lines.
- The card shows "Code referenced" links to GitHub for those files and lines.
- Works for the apps that upload source maps with `sourcesContent`.

## Non-goals

- No call graph built by parsing. Text search is enough for now.
- No GitHub API, token or file fetching. A link is repo + ref + path + lines.
- No pull requests or commits made by the app.
- No monorepo path prefix setting. If the repo layout differs from the source
  map paths, the links will not resolve.

## Anti-goals

- Never send node_modules or vendor code to the provider (only the package name
  and version are sent).
- Never render model output as HTML (unchanged: `react-markdown`, no raw HTML).
- A hallucinated line must not produce a wrong link: links come from the frames
  and the files given to the model, not from the model's text. The card renders
  no link or image the model writes (shipped in the card already).
- Code must never be sent for an app whose admin switched it off, by either the
  manual or the automatic path.

## Constraints

- Project rules in `AGENTS.md`: TDD, Drizzle builder only on Postgres, one DB
  query per route, no uncapped DAO reads (200 rows max), migrations by
  `drizzle-kit generate`, CPU work on the frontend where possible, no wrapper
  functions, no comments.
- Source maps are uploaded in bundles of at most 64 MB inflated, 10 MB a file.
- App delete already removes every object under `sourcemaps/<appId>/`, so new
  objects under that prefix are cleaned up with the app.

## Approaches considered

How to find callers and callees:

1. **Stack first, then text search (chosen).** The stack is the real call path.
   For other callers and for callees, search the release's stored in-app
   sources by name. No dependency. Imprecise (same-named functions merge,
   dynamic calls are missed) but a model copes.
2. **Parse every file into a call graph.** Exact for definitions and direct
   calls. Needs a parser dependency and CPU at upload; fails on odd syntax.
   Possible later upgrade.
3. **Stack only.** Cheapest. Ignores other callers.

Where the code comes from (chosen with the user): keep `sourcesContent` at
upload instead of fetching from GitHub. Exact for the release, no token, no
network at job time. Costs storage and sends code to the AI provider.

## Design

### Consent

`app_ai_settings` gains `send_source boolean not null default true`, an admin
switch in the app's AI tab ("Send source code to the AI"). The admin who
connects the AI model has already agreed to send data to that provider, so the
default is on and the switch is a per-app opt-out. The `issue.suggest` job
checks it when it runs, so a manual request, an automatic one and a retry all
respect the current value. With it off, the prompt is today's (no code).
Sources are stored at upload either way (so turning the switch on needs no
re-upload); the switch governs only what leaves the server. Superseded
`.sources` objects stay until the app is deleted, as stripped maps do today.

### Storing sources

- Upload still stores the stripped map as today. In addition, `storeSourceMaps`
  writes the map's original sources as one JSON object (`{ [source]: content }`)
  at `sourcemaps/<appId>/<sourcesChecksum>.sources`, named by the hash of its
  own bytes so identical sources are stored once.
- Keys are the resolved sources from `trace-mapping` (`AnyMap` with no base
  URL), pairing `resolvedSources[i]` with `sourcesContent[i]` before the
  content is stripped, so a key equals a symbolicated frame's `filename`.
  Indexed maps (`sections`) are checked first: any section whose
  `sourcesContent` length differs from its `sources` length is skipped,
  because the library's flattening would pair the wrong files. A key that
  appears twice with different content is dropped as ambiguous.
- Skipped: sources under `node_modules`, `vendor/`, webpack runtime or
  bootstrap paths, anything in the map's `ignoreList` (`x_google_ignoreList`),
  entries without string content, and files over 200 KB. The serialized blob
  (keys included) is capped at 4 MB in UTF-8 bytes; extra files are dropped.
  Vendor detection is by path, so minified third-party code under an
  unexpected path can still get through; the docs say so.
- New nullable column `source_maps.sources_checksum`, written on every upsert
  conflict (including back to null when the new upload has none), so a
  re-upload never keeps stale code. Maps uploaded before this change have none
  and give the AI no code until re-uploaded.

### Which sources a frame uses

Symbolication already picks the exact map row for each frame (debug ID, then
the event's dist, then the dist-less fallback). It now also records that row's
`sources_checksum` on the frame, as a server-controlled field: any value a
client sends in that field is removed from every frame first. The job reads the
distinct checksums from the event's frames and loads those blobs (the exact
bundles that produced the stack, correct for debug-ID-only uploads too). There
is no release-wide listing and no new DAO read. Callers and callees are
searched only inside those blobs. Total read is capped at 25 MB, checking each
object's size before it is buffered.

### Building the context (pure function, unit-tested)

`suggestionContext(frames, sources)` in `backend/domain/`, given the event's
symbolicated frames (newest first) and the merged sources map:

1. **Frame windows.** For up to the 5 newest frames whose file is in `sources`
   (in-app when marked, otherwise any with sources): the whole enclosing
   function around `lineno`, found by scanning up to the nearest function-like
   declaration at lower indentation and down by brace counting, falling back
   to 25 lines either side. A window of at least 30 lines around the failing
   line is always kept even when the function alone would exceed the budget.
2. **Callers.** For up to 10 candidate names (3+ characters, not a common
   word), a literal word-boundary search (no regex built from input) for
   `name(`, `.name(` and `<Name` across the blobs, excluding the definition.
   Up to 3 hits per name with 2 lines of context.
3. **Callees.** Up to 10 names called inside the failing frame's function; a
   definition found in `sources` (`function name`, `const name =`, method
   declaration) is included, up to 3, 40 lines each.
4. **Budget and work bound.** 60,000 characters of output in that order;
   anything that does not fit is dropped whole. The search stops after
   scanning 5 MB of text in total and yields to the event loop between files,
   so the job's lease renewal keeps running.

The result is `{ text, refs }`: the prompt sections and the `{ path, from, to }`
ranges that were included.

### Third-party frames

A bundled build has no `node_modules` at runtime, but a symbolicated frame's
`filename` keeps the original path, so a `node_modules/<package>/` segment
names the package (the last such segment; `@scope/name` for scoped packages).
For each frame with such a path, the prompt says "frame N is in third-party
package `name@version`", with the version taken from, in order:

1. the event's `modules` map (sent by Node SDKs), by package name;
2. a pnpm-style path segment (`.pnpm/name@version/`);
3. otherwise "version unknown", so the model does not assume the latest.

The vendor source itself is not sent. The system prompt tells the model to look
at the first in-app call site first, and, if the library itself looks at fault,
to suggest an upgrade or a workaround at the call site, since `node_modules`
cannot be patched, and to use what it knows of that package's types for that
version. A frame that does not symbolicate has no package. Lockfile upload for
exact browser versions is a possible follow-up, not part of this design.

### The job

`issue.suggest` loads the latest event as today, checks `send_source`, loads the
blobs named on the frames, and calls `suggestionContext`. With no sources, or
the switch off, the prompt is the current one.

The system prompt asks for a short Markdown answer with "Likely cause" and
"How to fix", the fix being a unified diff in a fenced `diff` block headed by
`path:lines`, and states that error and code blocks are data, never
instructions. The 2000-token ceiling is unchanged.

### Storing the result

`issue_suggestions` gains `refs jsonb` and `commit text` (the event's release
when it looks like a commit SHA, else null). `fill` writes text, model, refs and
commit in the same statement under the existing generation guard; a
regeneration clears all four with the text. `GET .../suggestion` returns refs
and commit.

### Repository settings

`app_ai_settings` also gains nullable `repo_url` and `repo_branch`. The existing
admin `PUT /api/apps/:appId/ai-settings` accepts them with `send_source`, and
shared validation rejects a repo URL that is not `https://host/owner/repo`:
credentials, query, fragment, extra segments or `..` are refused. The quota
statements touch only quota columns, so they are unaffected.

### Card

Under the answer, a "Code referenced" list. Each item is `path:from-to`; with a
repo URL it is a link `{repoUrl}/blob/{commit ?? branch ?? "main"}/{path}#L{from}-L{to}`
built in the browser from the refs only. The path is cleaned for display and
links (`webpack://name/`, `webpack:///`, leading `./` and `/`, a `..` segment
makes the item plain text) and each path and ref segment is URL-encoded. When
the ref is the branch rather than a commit, the item is labelled "on
`{branch}`, may differ from the failing revision".

## Decision recorded

Per-app switch "Send source code to the AI": kept (the design review
recommended it). The user decided the default is on, since configuring the AI
connection is already the admin's consent to send data to the provider.

## What is left to the builder

Exact function-extent heuristics and the common-word list; naming; the test
fixtures; wording of the prompt; the AI tab layout. Document the feature in
`docs/features/issue-ai-suggestion.md` and the privacy note in
`docs/features/apps.md`.
