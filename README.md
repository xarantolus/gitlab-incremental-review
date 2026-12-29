# GitLab Incremental Review

A browser extension for people who review the same merge request many times.
It adds an **Incremental changes** tab that shows, for each file, only what
changed since you last ticked it as _Viewed_. Files without changes since then
are hidden, and dimmed in the file tree.

The diffs, comments, review drafts and threads are GitLab's own, so everything
you write there is an ordinary GitLab comment.

## Install

```sh
npm install
npm run build           # Chrome, Chromium, Brave, Edge
npm run build:firefox   # Firefox
```

- **Chromium:** open `chrome://extensions`, turn on developer mode, choose
  _Load unpacked_ and pick `.output/chrome-mv3`.
- **Firefox:** open `about:debugging#/runtime/this-firefox`, choose _Load
  Temporary Add-on_ and pick `.output/firefox-mv3/manifest.json`. Firefox
  removes temporary add-ons when it closes; a permanent install needs a signed
  build.

## Self-hosted GitLab

gitlab.com works right away. For another instance, open it, right-click the
extension's icon and choose _Use GitLab Incremental Review on this domain_. The
browser asks for access to that host only.

The instance needs GitLab's new Changes page ("rapid diffs").

## How it works

- Ticking _Viewed_, in either tab, remembers the version on your screen.
  Unticking goes back to the version you had viewed before.
- Progress is stored in the extension, separately for each instance, user and
  merge request. It isn't synced between computers, and removing the extension
  deletes it.
- Files you ticked in GitLab before installing the extension are taken over the
  first time you open the tab, each from the version you ticked it at. This
  works in the browser you ticked them in, because GitLab keeps its ticks there.

## Known limits

- After a rebase or a merge from the target branch, a file's incremental diff
  can include lines that came from the target branch. Such files say so.
- A comment on a line that exists only in an older version appears in _Overview_
  but not in _Changes_, because that diff doesn't contain the line.
- The file count and the `+`/`-` totals at the top are GitLab's, for the whole
  merge request.

## Development

```sh
npm run dev        # Chromium with reload on change
npm run gate       # lint, types, unit tests, both builds
npm run test:e2e   # built extension in Chromium and Firefox, local fake GitLab
```

`CHROMIUM_PATH` and `FIREFOX_PATH` override the browsers used by the tests.
