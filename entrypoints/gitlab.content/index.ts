import { browser } from "wxt/browser";
import { defineContentScript } from "wxt/utils/define-content-script";
import "./style.css";
import {
	diffList,
	observeViewed,
	onViewedClick,
} from "../../src/gitlab/diff-list.ts";
import {
	displayedVersion,
	isPartialView,
	readDiffsApp,
} from "../../src/gitlab/diffs-app.ts";
import { DIFFS_APP, OLD_DIFFS } from "../../src/gitlab/hooks.ts";
import {
	changesUrl,
	incrementalUrl,
	isIncrementalUrl,
	isMergeRequestUrl,
	readPage,
} from "../../src/gitlab/page.ts";
import {
	type IncrementalView,
	startIncrementalView,
} from "../../src/incremental-view.ts";
import { log } from "../../src/log.ts";
import { setPageState } from "../../src/page-marks.ts";
import { createReviewStore } from "../../src/storage/reviews.ts";
import { createTickCheck } from "../../src/tick-check.ts";
import { createBar } from "../../src/ui/bar.ts";
import { keepTabs, reloadForChangesTab } from "../../src/ui/tab.ts";
import { showToast } from "../../src/ui/toast.ts";
import { describeVersion } from "../../src/ui/version.ts";

const currentUrl = () => new URL(location.href);

const domReady = () =>
	new Promise<void>((resolve) => {
		if (document.readyState !== "loading") resolve();
		else
			document.addEventListener("DOMContentLoaded", () => resolve(), {
				once: true,
			});
	});

export default defineContentScript({
	matches: ["https://gitlab.com/*"],
	runAt: "document_start",
	async main(ctx) {
		if (!isMergeRequestUrl(currentUrl())) return;
		const incremental = isIncrementalUrl(currentUrl());
		if (incremental) setPageState("loading");
		await domReady();

		const page = readPage(document, currentUrl());
		if (!page) {
			log.info(
				"Not used here: this page doesn't say which user or merge request it is for.",
			);
			setPageState(undefined);
			return;
		}
		log.info(
			`Version ${browser.runtime.getManifest().version} on !${page.ref.iid} of project ${page.ref.project}, ${incremental ? "incremental changes" : "GitLab's own page"}.`,
		);
		const store = createReviewStore(page.ref);
		ctx.onInvalidated(store.keepDownloading());
		const changes = changesUrl(page, currentUrl());

		const updateTabs = keepTabs(
			() => ({
				href: incrementalUrl(page, currentUrl()),
				active: incremental && /\/diffs\/?$/.test(location.pathname),
			}),
			ctx.signal,
		);
		if (!updateTabs() && document.querySelector(DIFFS_APP)) {
			showToast(
				"The Incremental changes tab could not be added, because GitLab's tabs have changed.",
			);
		}

		ctx.addEventListener(window, "wxt:locationchange", updateTabs);

		let view: IncrementalView | undefined;
		if (incremental) {
			window.addEventListener(
				"click",
				(event) => reloadForChangesTab(event, changes),
				{
					capture: true,
					signal: ctx.signal,
				},
			);
			const app = readDiffsApp(document);
			if (app && diffList(document)) {
				view = startIncrementalView({
					app,
					page,
					store,
					changesUrl: changes,
					signal: ctx.signal,
				});
			} else {
				setPageState(undefined);
				const bar = createBar();
				bar.show({ kind: "unsupported", changesUrl: changes });
				document.querySelector(OLD_DIFFS)?.before(bar.element);
			}
		}

		const tickCheck = createTickCheck(
			() =>
				showToast(
					"Your Viewed tick was not saved for incremental changes, because GitLab's page has changed.",
				),
			ctx.signal,
		);
		onViewedClick(tickCheck.clicked, ctx.signal);
		let explainedPartial = false;
		const viewed = observeViewed(
			document.body,
			async ({ element, path, headSha, viewed }) => {
				const app = readDiffsApp(document);
				if (!app) return;
				const version = displayedVersion(app, headSha, currentUrl());
				const partial = isPartialView(currentUrl());
				// A commit within a push is no version. GitLab keeps the tick, and the incremental tab
				// accepts it if the file didn't change after that commit.
				if (!version && partial) {
					tickCheck.settle(element);
					return;
				}
				try {
					if (!version)
						throw new Error(
							"This page doesn't show a version of the merge request.",
						);
					view?.keepInPlace(path);
					await (viewed
						? store.markViewed(path, version)
						: store.undoViewed(path, version.id));
					log.info(
						`Saved a file as ${viewed ? "viewed" : "not viewed"} at version ${version.number}.`,
					);
					if (viewed && partial && !explainedPartial) {
						explainedPartial = true;
						showToast(
							`Files you tick here count as viewed up to ${describeVersion(version)}, including earlier changes this page doesn't show.`,
						);
					}
				} catch (error) {
					const reason = error instanceof Error ? error.message : String(error);
					showToast(
						`Your review progress for ${path} was not saved. ${reason}`,
					);
				}
				tickCheck.settle(element);
			},
		);
		ctx.onInvalidated(() => viewed.disconnect());
	},
});
