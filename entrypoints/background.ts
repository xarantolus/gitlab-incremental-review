import "webext-dynamic-content-scripts";
import addPermissionToggle from "webext-permission-toggle";
import { defineBackground } from "wxt/utils/define-background";

export default defineBackground({
	type: "module",
	main() {
		addPermissionToggle({
			title: "Use GitLab Incremental Review on this domain",
			reloadOnSuccess: true,
		});
	},
});
