# GitLab Incremental Review

GitLab Incremental Review is an unofficial browser extension for Chromium-based browsers and Firefox that adds an "Incremental changes" tab to [GitLab](https://gitlab.com) merge requests. For each file, it shows only what changed since you last marked it as viewed, so a tenth review round doesn't mean reading everything a tenth time.

### Features

- Only the changes since your last look, per file, even if you viewed each file at a different version
- Never more to read than in GitLab: if a file's whole diff is shorter than the changes since your last look, you see that instead
- Files without new changes are hidden, and dimmed in the file tree
- Unchanged files with open threads stay visible, collapsed
- In large merge requests, changed files are open even where GitLab collapses them; deleted and generated files stay collapsed until you open them
- Works with stacked merge requests: updating or merging the one below doesn't bring back files the author of this one left alone
- Comments, review drafts, suggestions and threads are GitLab's own and end up on the right lines
- Works on gitlab.com and self-hosted instances, with separate progress for each
- Files you had ticked as viewed before installing the extension are taken over
- Several tabs on the same merge request stay in sync
- Progress follows you to your other computers through the browser's own sync

### Screenshots

|              GitLab's Changes tab               |                       Incremental changes                       |
| :---------------------------------------------: | :-------------------------------------------------------------: |
| ![Changes tab](.github/screenshots/changes.png) | ![Incremental changes tab](.github/screenshots/incremental.png) |

### Warning about LLM-generated code

This extension is significantly vibe-coded / created using LLMs. Most of its code has not been thoroughly reviewed by a human. It might open your garage door.

### Installation & updates

- **Firefox:** [install it from Mozilla's add-on site](https://addons.mozilla.org/firefox/addon/gitlab-incremental-review/). Firefox keeps it up to date.
- **Chrome, Chromium, Brave, Edge:** [download `gitlab-incremental-review-chrome.zip`](../../releases/latest/download/gitlab-incremental-review-chrome.zip) and unpack it to a folder you keep. Open `chrome://extensions`, turn on "Developer mode", choose "Load unpacked" and pick that folder. It doesn't update itself; you can watch this repository to get notified for releases. To update, replace the folder's contents and press the reload button on the extension's card. Don't remove the extension, as that deletes your review progress.

### Self-hosted GitLab

gitlab.com works right away. For any other instance, open it, right-click the extension's icon and choose "Use GitLab Incremental Review on this domain". The browser then asks for access to that host only.

The instance needs GitLab's new Changes page ("rapid diffs"). Without it, the tab says so and links to the normal Changes tab.

### Sync between computers

The extension uses the browser's own sync and has no setting for it. Without it, progress simply stays on the computer.

- **Firefox:** sign in to the same Mozilla account on both computers and keep "Add-ons" selected in the sync settings. Firefox syncs about every 10 minutes, or when you choose "Sync now".
- **Chrome:** sign in to the same Google account on both computers with sync turned on for extensions. Unpack the extension to the same folder path on both, because Chrome derives its identity from that path.

If you reviewed the same merge request on both before they synced, what you viewed on either counts as viewed. A file is only unticked on the other computer if you unticked it yourself. Firefox and Chrome don't sync with each other. Browsers allow little space for this, so the merge requests you reviewed longest ago stop being synced when it runs out; each computer keeps its own progress.

### How it works

- Ticking "Viewed", in either tab, remembers the version on your screen. Unticking goes back to the version you had viewed before.
- GitLab computes and renders the diffs; the extension only picks the version each file starts from.
- Progress is stored in the extension. The extension itself only talks to the GitLab instance you're looking at. If browser sync is on, the browser also stores the instance's address, project and merge request numbers, file paths and viewed versions in your browser account.

### Troubleshooting

The extension writes what it does to the console, starting with `[GitLab Incremental Review]`: what it found and saved in the console of the merge request's page (F12), and what it hands to the browser's sync in its own console (`about:debugging#/runtime/this-firefox` or `chrome://extensions`, then "Inspect"). There, `await browser.storage.sync.get()` (`chrome.…` in Chrome) shows what is synced; Firefox's storage view lists only local data. Progress from another computer appears in the local data once you open that merge request.

### Limitations

- Removing the extension deletes the progress on that computer.
- After progress arrives from another computer, GitLab's own Viewed ticks are updated to match when you open the Incremental changes tab, and show after the next page load.
- After a rebase or a merge from the target branch, files that only the target branch changed are hidden. If the author changed a file as well, the target branch's lines in it are hidden behind a button. Lines that touch the author's stay visible, and if GitLab doesn't provide what is needed to tell them apart, the file is marked.
- A comment on a line that only exists in an older version shows up in Overview, but not in Changes, because that diff doesn't contain the line.
- The file count and the `+`/`-` totals at the top are GitLab's, for the whole merge request.
- Ticks from before the installation can only be taken over in the browser you made them in, because GitLab keeps them there.
- The extension relies on internals of GitLab's page, so a GitLab update can break it. It checks for that and shows a warning.

### Development

```sh
npm install
npm run dev          # Chromium, reloads on change
npm run gate         # lint, types, unit tests, both builds
npm run test:e2e     # built extension in Chromium and Firefox, against a local fake GitLab
npm run zip          # package for Chromium
npm run zip:firefox  # package for Firefox
```

`CHROMIUM_PATH` and `FIREFOX_PATH` override the browsers used by the tests.

To release, raise the version with `npm version <version> --no-git-tag-version`, commit and push to `main`. GitHub Actions tests it, creates the tag, publishes the packages and submits the Firefox package to Mozilla with the listing in `store/firefox.json`. For that, the repository needs the secrets `FIREFOX_JWT_ISSUER` and `FIREFOX_JWT_SECRET` with your [API keys](https://addons.mozilla.org/developers/addon/api/key/).

To check the keys locally, copy `.env.submit.example` to `.env.submit`, fill them in and run `npm run submit:firefox -- --dry-run`.

### License

[MIT](LICENSE)

### Trademark

GitLab is a trademark of GitLab Inc. This extension is not affiliated with or endorsed by GitLab Inc.
