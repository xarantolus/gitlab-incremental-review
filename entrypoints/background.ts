import "webext-dynamic-content-scripts";
import addPermissionToggle from "webext-permission-toggle";
import { defineBackground } from "wxt/utils/define-background";

import { startUploading } from "../src/storage/reviews.ts";

export default defineBackground({
	type: "module",
	main() {
		startUploading();
		addPermissionToggle({
			title: "Use GitLab Incremental Review on this domain",
			reloadOnSuccess: true,
		});
	},
});
