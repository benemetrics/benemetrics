# Linear

An issue's detail, on the issue page and in the issues side panel, has a
**Create in Linear** button. It is a plain link to Linear's own new-issue form,
opened in a new tab (`rel="noopener noreferrer"`), prefilled from the issue.
Benemetrics holds no Linear credential, makes no request to Linear and has no
backend for it: the browser builds the link (`frontend/src/lib/linear-link.ts`).

## What the link prefills

`https://linear.new?title=…&description=…`, encoded with `URLSearchParams`.
Linear documents only `+` for spaces; it documents no `links` or `team` query
parameter, so neither is sent.

- **Title:** `<type>: <message>`, cut to 200 characters. An issue whose title
  had no `Type: ` prefix reads `Error: <title>`.
- **Description**, one line each, left out when the issue has none:
  1. `Benemetrics issue: <issue page URL>`, built from the browser's origin.
     It holds the issue's UUID. It is first so it is the last line to go and so
     a later lookup can find the ticket by searching Linear for that UUID.
  2. the short id, event and user counts and last seen;
  3. the culprit;
  4. the top in-app frame (`file:line in function`), or the first frame when
     none is in-app.
- **Length:** Linear documents no URL length limit. The link is capped at 2000
  characters; past that the description loses lines from the end, and if the
  first line alone is still too long the title is shortened. The title is cut
  by character, never through an emoji.

## What it does not do

- It shows to everyone who can see the issue, not only people who can resolve
  it, and whether or not the team uses Linear.
- It does not know whether a ticket was created, so a second click opens a
  second form. Nothing is stored and nothing syncs back.
- It does not preselect a team: Linear takes one only from the path
  (`linear.app/team/ENG/new`), and no setting holds a team yet.

The planned next steps (an instance-wide Linear connection with a lookup that
shows an existing ticket, then a `linear` alert-channel type) are in
`docs/superpowers/specs/2026-12-16-linear-integration-design.md`.
