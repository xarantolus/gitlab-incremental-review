import "webext-dynamic-content-scripts";
import addPermissionToggle from "webext-permission-toggle";
import { browser } from "wxt/browser";
import { defineBackground } from "wxt/utils/define-background";
import { log } from "../src/log.ts";
import {
	shareExistingProgress,
	startUploading,
} from "../src/storage/reviews.ts";

export default defineBackground({
	type: "module",
	main() {
		startUploading();
		const share = () =>
			shareExistingProgress().catch((error: unknown) =>
				log.warn("Existing progress could not be synced.", error),
			);
		// The events only wake this script up. They can be missed, so it doesn't rely on them.
		browser.runtime.onInstalled.addListener(share);
		browser.runtime.onStartup.addListener(share);
		void share();
		addPermissionToggle({
			title: "Use GitLab Incremental Review on this domain",
			reloadOnSuccess: true,
		});
	},
});
