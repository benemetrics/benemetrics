# Linear "Create in Linear" button Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** An issue page and the issues side panel show a "Create in Linear" button that opens Linear's new-issue form prefilled from the issue.

**Architecture:** Frontend only. A pure function builds the `https://linear.new` URL from the issue view and the issue page URL; `IssueDetail` renders it as a link that opens in a new tab. No backend, no key, no database.

**Tech Stack:** React 19, react-router-dom, bun test with happy-dom and Testing Library, lucide-react.

**Spec:** `docs/superpowers/specs/2026-12-16-linear-integration-design.md` (section 1, phase 1). Phases 2 (connections and lookup) and 3 (the `linear` channel) are not part of this plan.

## Global Constraints

- No backend change, no new route, no migration, no request to Linear from Benemetrics.
- The issue's UUID (`issue.id`) must appear verbatim in the description, inside the issue page URL: phase 2 finds the ticket by searching Linear for it.
- No `links` or `team` query parameter: Linear does not document them. Only `title` and `description`.
- Encode with `URLSearchParams` (Linear documents `+` for spaces and nothing else).
- The whole URL stays at or under 2000 characters; Linear documents no limit, so this is a conservative cap.
- The button opens a new tab with `rel` containing `noopener`.
- The button is visible to readers, not only to people with write access.
- No code comments. No constants used once. No wrapper functions that only call another function.
- Tests are `bun test` files in `frontend/src/test/`.

## Review Focus

- A title or message containing `&`, `#`, `+`, `%`, newlines or emoji arrives intact after decoding. Pinned in Task 1.
- A huge message, culprit or stack frame cannot push the URL past 2000 characters or drop the issue URL line. Pinned in Task 1.
- An issue with no frames, no culprit and an empty message produces no `undefined` or blank bullet lines. Pinned in Task 1.
- A user without write access still sees the button. Pinned in Task 2.
- The link cannot give the opened page access to `window.opener`. Pinned in Task 2.

---

### Task 1: The URL builder

**Files:**
- Create: `frontend/src/lib/linear-link.ts`
- Test: `frontend/src/test/linear-link.test.ts`

**Interfaces:**
- Consumes: `Issue` and `Frame` from `@/lib/data` (`issue.id`, `type`, `message`, `culprit`, `shortId`, `events`, `users`, `lastSeen`, `frames`; a frame has `file`, `fn`, `line`, `inApp`; `frames[0]` is the innermost call).
- Produces: `linearNewIssueUrl(issue: Issue, issueUrl: string): string`, an absolute `https://linear.new?...` URL.

- [ ] **Step 1: Write the failing tests** in `frontend/src/test/linear-link.test.ts`. Build a fixture `Issue` (copy the field set from `frontend/src/test/issue-view.test.ts`'s record through `toIssueView`, or write the literal) with `id: "2f1c7d1e-0000-7000-8000-000000000001"` and `issueUrl = "https://bene.example/projects/p/apps/a/issues/2f1c7d1e-0000-7000-8000-000000000001"`. Parse the result with `new URL(...)` and read `searchParams`. Tests:
  - `starts at linear.new with only title and description`: `url.origin + url.pathname` is `https://linear.new/`, and the parameter names are exactly `["title", "description"]`.
  - `titles the ticket with the issue type and message`: `title` equals `TypeError: Cannot read properties of undefined` for type `TypeError` and that message.
  - `puts the issue url, with its uuid, on the first description line`: `description.split("\n")[0]` contains `issueUrl`; the whole description contains `issue.id`.
  - `names the top in-app frame and the culprit`: with frames `[{ file: "node_modules/x.js", fn: "lib", line: 1, col: 1, inApp: false }, { file: "src/cart.ts", fn: "add", line: 12, col: 3, inApp: true }]` the description contains `src/cart.ts:12` and `add`, and not `node_modules/x.js`; it contains the culprit.
  - `keeps awkward characters intact`: a message `a&b #1 100% +1 ✓\nsecond line` round-trips: `title` contains it exactly after `searchParams.get`.
  - `stays under 2000 characters and keeps the issue url when the content is huge`: message, culprit and frame function of 5000 characters each; `result.length <= 2000` and `searchParams.get("description")` contains `issueUrl`.
  - `leaves out what the issue does not have`: empty `culprit`, empty `message`, `frames: []`; the description has no `undefined`, no empty bullet (`/^- *$/m` does not match) and still contains `issueUrl`.

- [ ] **Step 2: Run to verify they fail.**
  Run: `cd frontend && bun test --isolate src/test/linear-link.test.ts`
  Expected: FAIL, the module `../lib/linear-link` cannot be found.

- [ ] **Step 3: Implement `linearNewIssueUrl(issue: Issue, issueUrl: string): string` in `frontend/src/lib/linear-link.ts`.**
  - Title: `${issue.type}: ${issue.message}` (an issue whose title had no `Type: ` prefix shows as `Error: <title>`; accepted).
  - Description lines, in this order, each skipped when its value is empty: `Benemetrics issue: <issueUrl>`; `- Issue: <shortId> (<events> events, <users> users, last seen <lastSeen>)`; `- Culprit: <culprit>`; `- Top frame: <file>:<line> in <fn>` for the first `inApp` frame, else `frames[0]`, else skipped. Join with `\n`.
  - Fit: build `https://linear.new?${new URLSearchParams({ title, description })}`; while it is longer than 2000 characters and more than one description line remains, drop the last line and rebuild; if the single first line still does not fit, truncate the title until it does. The first line is never dropped.

- [ ] **Step 4: Run to verify they pass.**
  Run: `cd frontend && bun test --isolate src/test/linear-link.test.ts`
  Expected: PASS, 7 tests.

- [ ] **Step 5: Commit.**

```bash
git add frontend/src/lib/linear-link.ts frontend/src/test/linear-link.test.ts
git commit -m "feat: build the prefilled Linear new-issue URL for an issue"
```

### Task 2: The button on the issue detail, and the feature doc

**Files:**
- Modify: `frontend/src/components/issue-detail.tsx` (the action row at lines 63-83: it is rendered only when `canWrite`; the status buttons stay gated, the new link does not)
- Modify: `frontend/src/test/issue-page.test.tsx` (`show(search)` currently hardcodes `canWrite: true`; add a second parameter `canWrite = true`)
- Create: `docs/features/linear.md`

**Interfaces:**
- Consumes: `linearNewIssueUrl(issue: Issue, issueUrl: string): string` (Task 1); `buildHref(to, params)` and `useParams` from `@/components/app-link`; the issue page path `/projects/$projectId/apps/$appId/issues/$issueId` (already used in `projects.$projectId.apps.$appId.events.$eventId.tsx:39`); `ExternalLink` from `lucide-react`.
- Produces: an anchor named "Create in Linear" in `IssueDetail`, shown on both the issue page and the issues side panel (the component is shared).

- [ ] **Step 1: Write the failing tests** in `frontend/src/test/issue-page.test.tsx`, using the existing fixtures (issue `i1`, app `a1`, project `p`, `window.location` is `http://localhost/`):
  - `links to a prefilled Linear form`: `show("")`, then `const link = await screen.findByRole("link", { name: "Create in Linear" })`. `link.getAttribute("href")` starts with `https://linear.new?`. Decoded `description` (via `new URL(href).searchParams`) contains `http://localhost/projects/p/apps/a1/issues/i1`. `link.getAttribute("target")` is `_blank`.
  - `does not give the Linear page access to the opener`: the same link's `rel` contains `noopener`.
  - `shows the Linear link to people who cannot write`: `show("", false)`; the link is present and the `Resolve` button is absent (`screen.queryByRole("button", { name: /resolve/i })` is null).

- [ ] **Step 2: Run to verify they fail.**
  Run: `cd frontend && bun test --isolate src/test/issue-page.test.tsx`
  Expected: the three new tests FAIL (no link named "Create in Linear"); the existing tests still pass.

- [ ] **Step 3: Implement the button in `frontend/src/components/issue-detail.tsx`.**
  - `useParams()` from `@/components/app-link` gives `projectId`; the issue page URL is `` `${window.location.origin}${buildHref("/projects/$projectId/apps/$appId/issues/$issueId", { projectId, appId, issueId: issue.id })}` `` (`appId` is already a prop).
  - Always render the action row; keep the Resolve/Ignore/Reopen buttons inside `canWrite &&`. Add an `<a href={linearNewIssueUrl(issue, issueUrl)} target="_blank" rel="noopener noreferrer">` with an `ExternalLink` icon and the text `Create in Linear`, styled like `Btn` ghost. `Btn` renders a `<button>` and cannot hold an anchor, so reuse its class names on the anchor or extend `Btn` minimally; do not refactor `Btn` beyond that.
  - The side panel in `projects.$projectId.apps.$appId.index.tsx` renders the same component under the same params, so it needs no change; confirm by reading, not by editing.

- [ ] **Step 4: Run to verify they pass, then the frontend suite and the typecheck.**
  Run: `cd frontend && bun test --isolate src/test/issue-page.test.tsx`
  Expected: PASS.
  Run: `cd frontend && bun run test`
  Expected: the whole frontend suite passes.
  Run: `bun run typecheck`
  Expected: no errors.

- [ ] **Step 5: Write `docs/features/linear.md`.** Plain description of what phase 1 does and does not do: the button on the issue page and the side panel; what it prefills and why the issue URL is the first line (so a later lookup can find the ticket); that it needs no key and does not know whether a ticket was created, so a second click opens a second form; no team preselection; Linear documents no URL length limit, so the link is capped at 2000 characters and trims the description from the end. One line linking `docs/superpowers/specs/2026-12-16-linear-integration-design.md` for the planned phases.

- [ ] **Step 6: Commit** (the design doc and this plan go in with it if they are still uncommitted).

```bash
git add frontend/src/components/issue-detail.tsx frontend/src/test/issue-page.test.tsx docs/features/linear.md docs/superpowers
git commit -m "feat: add a Create in Linear button to the issue detail"
```

### Task 3: Review

- [ ] **Step 1: Run `/code-review` on the branch and fix every finding that needs no decision.** Check specifically that nothing was added that no test or requirement needs, and that the `IssueDetail` change did not alter the existing status buttons for writers.
- [ ] **Step 2: Open the issue page in a browser and click the button once**, to confirm Linear shows the title and the description with line breaks intact. Newlines and Markdown are not documented by Linear; if they do not survive, change the separator in Task 1's builder and its test, and record what Linear does in `docs/features/linear.md`.
