import { defineConfig } from "wxt";

export default defineConfig({
	imports: false,
	// Readable for store reviewers and anyone inspecting the extension.
	vite: () => ({ build: { minify: false, cssMinify: false } }),
	// Without the version, so the README can link to the latest release's files.
	zip: {
		artifactTemplate: "{{name}}-{{browser}}.zip",
		sourcesTemplate: "{{name}}-sources.zip",
	},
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
				strict_min_version: "140.0",
				data_collection_permissions: { required: ["none"] },
			},
		},
	},
});
