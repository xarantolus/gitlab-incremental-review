import { defineConfig } from "wxt";

export default defineConfig({
	imports: false,
	manifest: {
		name: "GitLab Incremental Review",
		permissions: [
			"storage",
			"unlimitedStorage",
			"scripting",
			"contextMenus",
			"activeTab",
		],
		optional_host_permissions: ["*://*/*"],
		action: { default_title: "GitLab Incremental Review" },
		browser_specific_settings: {
			gecko: {
				id: "gitlab-incremental-review@extension",
				strict_min_version: "128.0",
				data_collection_permissions: { required: ["none"] },
			},
		},
	},
});
