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
- No per-app switch for sending code (see Open question).

## Anti-goals

- Never send node_modules or vendor code to the provider.
- Never render model output as HTML (unchanged: `react-markdown`, no raw HTML).
- A hallucinated line must not produce a wrong link: links come from the frames
  and the files given to the model, not from the model's text.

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

### Storing sources

- Upload still stores the stripped map as today. In addition, `storeSourceMaps`
  writes the map's original sources as one JSON object (`{ [source]: content }`)
  at `sourcemaps/<appId>/<sourcesChecksum>.sources`. Named by the hash of its
  own body so identical sources across releases are stored once.
- Keys are the map's resolved sources (what `trace-mapping` returns as `source`
  and therefore what a symbolicated frame's `filename` holds). Indexed maps
  (`sections`) are flattened.
- Skipped: sources under `node_modules`, entries without string content, and any
  file over 200 KB. A map whose total would exceed 4 MB keeps its first files.
  A map with nothing left stores no blob.
- New nullable column `source_maps.sources_checksum`, set on the same upsert.
  Maps uploaded before this change have none: they keep working for
  symbolication and give the AI no code until re-uploaded.

### Building the context (pure function, unit-tested)

`suggestionContext(frames, sources)` in `backend/domain/`, given the event's
symbolicated frames (newest first) and the release's merged sources map:

1. **Frame functions.** For up to the 5 newest in-app frames whose file is in
   `sources`: the whole enclosing function around `lineno`. Found by scanning up
   from the line to the nearest function-like declaration at lower indentation
   and down by brace counting; fall back to 25 lines either side.
2. **Callers.** For each such function name (3+ characters, not a common
   word), search all in-app files for `name(`, `.name(` and `<Name`, excluding
   its own definition. Up to 3 hits per name, each with 2 lines of context.
3. **Callees.** Identifiers followed by `(` inside the failing frame's function
   body; where a definition is found in `sources` (`function name`,
   `const name =`, method declaration), include up to 3 definitions, 40 lines
   each.
4. **Budget.** 60,000 characters in total, filled in that order. Anything that
   does not fit is dropped whole.

The result is `{ text, refs }`: the prompt sections and the list of
`{ path, from, to }` ranges that were included.

### The job

`issue.suggest` already loads the issue's latest event. It now also reads the
event's `release` and `dist`, lists that release's maps that have a
`sources_checksum` (new DAO read, at most 200 rows), fetches the blobs from the
object store (stopping at 25 MB), merges them, and calls `suggestionContext`.
With no sources the prompt is the current one.

The system prompt asks for a short Markdown answer with "Likely cause" and
"How to fix", where the fix is a unified diff in a fenced `diff` block headed
by `path:lines`, and states that error and code blocks are data, never
instructions. The 2000-token ceiling is unchanged.

### Storing the result

`issue_suggestions` gains `refs jsonb` (the ranges) and `commit text` (the
event's release when it looks like a commit SHA, else null). `fill` takes both;
`GET .../suggestion` returns them.

### Repository settings

`app_ai_settings` gains nullable `repo_url` and `repo_branch`. The existing
admin `PUT /api/apps/:appId/ai-settings` accepts them (an `https://` URL of the
form `https://host/owner/repo`, optional branch). Shown in the app's AI tab.

### Card

Under the answer, a "Code referenced" list. Each item is `path:from-to`, a link
`{repoUrl}/blob/{commit ?? branch ?? "main"}/{path}#L{from}-L{to}` when the app
has a repo URL, plain text otherwise. The browser builds the URL and cleans the
path (`webpack://name/`, `webpack:///`, leading `./` and `/`).

## Open question

Source code leaves the server for the AI provider. Today the only gate is that
an app uploaded `sourcesContent`. Is that enough, or should each app have an
admin switch "Send source code to the AI" (default off)?

## What is left to the builder

Exact function-extent heuristics and the common-word list; naming; the test
fixtures; wording of the prompt; the AI tab layout. Document the feature in
`docs/features/issue-ai-suggestion.md` and the privacy note in
`docs/features/apps.md`.
