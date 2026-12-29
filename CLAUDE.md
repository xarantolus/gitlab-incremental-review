# GitLab Incremental Review

A browser extension that adds an "Incremental changes" tab to GitLab merge
requests. Per file, it shows only what changed since the reviewer last marked
that file as viewed; files without changes since then are hidden. Review
comments made there are ordinary GitLab comments on the correct lines.

If `CLAUDE.local.md` exists next to this file, read it first. It holds
machine-local notes and wins over this summary.

## Working

- Research, then plan, then build. Agree on a written plan before anything
  that touches more than one file, including every state each view can be in
  (empty, loading, cached, refreshing, failed with and without data).
- Ask only real decisions, with a recommendation. Measure instead of
  guessing: GitLab's page and API are checked in a real browser, not
  remembered.
- Verify every change with the built extension in a real browser and back it
  with screenshots. Report exactly what was and wasn't tested.
- Production quality, no shortcuts, but the simplest code that does the job.
- Keep the loop fast. Iterate against a running browser; run the full gate
  before pushing, not after every small edit.
- When there is a visual choice, show a few screenshots or quick mockups, or
  just ask. Don't spend long producing alternatives.

## Engineering

- GitLab does the heavy lifting. It computes and renders the diffs and handles
  comments, drafts and threads; we only choose the version each file starts
  from. Don't rebuild anything GitLab's page already does.
- Prefer maintained packages and platform features over hand-rolled code. Check maintenance, licence, bundle size and Manifest V3
  compatibility (no remote code, no `eval`) when adding one.
- One implementation per behaviour and one source of truth per fact.
- Every request has a timeout and can be aborted. Coalesce identical in-flight
  requests and don't refetch what is already known. Follow
  pagination to the end; never treat the first page as the whole list.
- Cache-first where data can change: show what is known at once and refresh
  behind it. A failed refresh keeps what is shown. Content addressed by a
  commit SHA never changes and is never fetched twice.
- Long or costly work is stoppable and visible.
- No host-, server-, organisation- or machine-specific values in committed
  files, including tests and fixtures. Test data is invented.
- Never build for one server. Self-managed GitLab instances, relative URL
  roots and older versions count. Optional capabilities follow what the server
  reports; a 403, 404 or 501 from an optional endpoint turns the feature off
  rather than showing an error.
- One bad element never fails a page: parse lists per element, skip what
  doesn't parse, and log the id and type of what was skipped.
- Compare server facts, not clocks. "Changed since viewed" is decided by
  commit and blob SHAs, never by timestamps.
- Errors keep what the server said. Say "offline" only when no answer arrived.
  One mapper from failure to user-facing text.
- Never claim a file is unchanged when that isn't known. If a viewed snapshot
  is gone (force-push, garbage collection), say so and show the full diff.

## Types

- TypeScript in the strictest configuration: `strict`,
  `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`,
  `noImplicitOverride`, `verbatimModuleSyntax`.
- Parse, don't validate. Everything from outside (API responses, extension
  storage, messages between contexts, the DOM, URLs) is `unknown` until a
  schema at the boundary turns it into a domain type. Code past the boundary
  relies on the type and never checks again.
- Types are inferred from the schema (`z.infer`), never written twice.
- Make illegal states unrepresentable. Use discriminated unions for anything
  with variants or states (`{ status: "failed", error }`), not booleans and
  optional fields that only make sense in some combinations.
- Brand values that share a primitive but must not be mixed up: commit SHA,
  blob SHA, project id, MR iid, file path, old and new line number. Only a
  parser creates a branded value.
- `switch` over a union is exhaustive, enforced by `never`.
- No `any`, no non-null `!`, no `as` except `as const` and inside the
  constructor of a branded type. No `@ts-ignore` or `@ts-expect-error`.
- Expected failures are values in the return type; exceptions are for bugs.
- Data is `readonly`. Convert dates, enums and ids once, on receipt.
- Other people's JSON is parsed leniently (unknown fields ignored, unknown
  enum values kept as unknown), our own strictly.

## Stored data

- Losing a user's review progress is a serious bug. Stored data has a schema
  version and a tested migration for every change. Data that can't be read is
  kept and reported, never silently overwritten or reset.
- Everything is stored per GitLab instance. The key is the instance's base URL
  (origin plus relative URL root), then user, project id, merge request and
  file. Ids from two instances never meet; the instance is part of the type,
  not a convention.
- Review progress lives in extension-owned storage, never in the page's
  `localStorage`, which GitLab and site-data clearing can wipe.
- A file shows as viewed only after the write has succeeded. A failed write is
  shown to the user.
- Several tabs may review at once. Writes are per file and transactional, so
  one tab never overwrites another's progress, and open tabs pick up changes.
- Review progress is never evicted to save space. Only caches that can be
  fetched again are.

## Browser extension

- Manifest V3, one codebase for Chromium and Firefox. Browser differences stay
  in the framework or one adapter, never spread through features.
- Ask for the fewest permissions that work. gitlab.com works out of the box;
  the user adds any self-hosted instance (such as `gitlab.example.com`), which
  requests access to that host only, at runtime, from a user action. Every
  feature works the same on both. Justify every new permission in the commit
  that adds it.
- The service worker can stop at any moment. Keep no state in its memory,
  register listeners synchronously at top level, and persist before replying.
- Content scripts run in the isolated world. Use the main world only when a
  page API can't be reached otherwise, and treat everything from it as
  hostile input.
- Diff elements we hand to GitLab live in its page, because its own code has to
  run them. Our few additions sit next to them with `gir-` classes and GitLab's
  CSS variables, so they follow its theme and dark mode.
- GitLab is a single-page app: handle navigation without a reload, elements
  that appear late or get replaced, and back/forward. Wait with observers,
  never with fixed delays. Mounting twice must be harmless.
- Everything that knows GitLab's DOM lives in one module, prefers stable hooks
  (`data-testid`, ids, URLs) over classes and text, and degrades quietly: if a
  hook is gone, GitLab's own page must keep working.
- GitLab's internal page routes (`diff_file`, `diff_files_metadata`) are fine,
  but only inside `src/gitlab/`, parsed like any outside data and with a clear
  message when they are missing. Use the user's existing session; never ask
  for, store or log tokens.
- Never build HTML from strings. The one exception is a diff GitLab rendered
  itself, inserted unchanged. Paths, names and messages go in as text.
- Nothing leaves the browser except requests to the GitLab instance being
  viewed. No analytics. No code or comment content in logs.
- Write to GitLab only as the direct result of a user action, once per action.
- Clean up on context invalidation: listeners, observers, timers and mounted
  UI all go when the extension reloads or updates.

## Code style

- Minimal comments. Only the non-obvious why, never what the code says or how
  it got there. Plain everyday names.
- No hacks: no fixed delays racing the page, no patching of page globals, no
  lint suppressions. Fix the cause or drop the feature.
- Small single-purpose modules. Decisions live in pure, testable functions
  without DOM or browser APIs; components only render state.
- UI modules don't fetch or parse.
- Type checking and lint stay at zero.
- Delete what's unused, including mock data and experiments.
- Generate project files with their tools (`wxt init`, `biome init`,
  `npm pkg set`) instead of writing them by hand, then adjust them.

## Testing

- Test behaviour from the user's point of view (given this merge request and
  these actions, the user sees this), not implementation details.
- A new test must fail when the behaviour it checks is broken.
- Automated tests use invented fixtures or a local fake server, never a real
  GitLab. Fakes answer with GitLab's real shapes.
- Line mapping for comments is tested hardest: added, removed, unchanged,
  renamed, deleted, rebased and moved lines.
- Wait for a condition, never a fixed time.
- Find what the user finds: roles, labels, text.

## UI

- Look and behave like the GitLab page around it; reuse its CSS variables
  before inventing colours.
- Keyboard accessible, visible focus, labels on icon-only controls, text
  contrast at least 4.5:1.
- Loading keeps content on screen. Errors say what happened and what to do.
  Empty states say why they are empty.
- Never move content under the reader. Reserve space for what arrives late.
- Never show "nothing changed" while loading, and never spin forever: a failed
  first load shows the cause and Retry.
- Never lose a typed comment: a failed submit keeps the text.

## Git and gate

- Before pushing, run the gate once: `npm run gate` (lint, type check, unit
  tests, both builds) and `npm run test:e2e` (built extension in Chromium and
  Firefox against a local fake GitLab).
- Commit after every feature or fix. Every commit builds on its own. Stage
  files explicitly (never `git add -A`) and check `git show --stat`.
  Imperative, plain-sentence commit messages.
- Never commit secrets, browser profiles, session data or local notes.
