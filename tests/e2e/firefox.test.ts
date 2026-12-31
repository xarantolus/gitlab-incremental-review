import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import puppeteer from "puppeteer-core";
import { it } from "vitest";
import { prepareExtension } from "./extension.ts";
import { startFakeGitlab } from "./fake-gitlab.ts";

const executablePath = process.env.FIREFOX_PATH ?? "/usr/bin/firefox";

it("shows only what changed in Firefox", { timeout: 60_000 }, async () => {
	const gitlab = await startFakeGitlab({ root: "/gitlab", stickyHeader: true });
	const browser = await puppeteer.launch({
		browser: "firefox",
		executablePath,
		headless: true,
	});
	try {
		await browser.installExtension(
			await prepareExtension("firefox-mv3", "http://127.0.0.1/*"),
		);
		const page = await browser.newPage();
		page.setDefaultTimeout(10_000);
		gitlab.push({ "a.ts": "a1", "b.ts": "b1" });
		await page.goto(gitlab.changesUrl);
		await page.locator(".gir-tab a").click();
		await page.locator("::-p-text(2 files not viewed yet)").wait();
		await page.waitForSelector(
			"streaming-element [data-viewed-checkbox]:enabled",
		);
		for (const box of await page.$$("[data-viewed-checkbox]"))
			await box.click();
		await page
			.locator("::-p-text(Nothing changed since your last review)")
			.wait();
		await page.waitForSelector(".merge-request-sticky-header .gir-tab.active");
		gitlab.push({ "a.ts": "a2", "b.ts": "b1" });
		await page.reload();
		await page.locator("::-p-text(only new: a2)").wait();
		await page.locator("::-p-text(1 unchanged file hidden)").wait();
		const box = await page.waitForSelector(
			"diff-file[data-gir-diff] [data-viewed-checkbox]:enabled",
		);
		await box?.click();
		await page
			.locator("::-p-text(Nothing changed since your last review)")
			.wait();
		await page.waitForFunction(
			() => document.querySelectorAll("diff-file").length === 2,
		);
	} finally {
		await browser.close();
		await gitlab.close();
	}
});

it("takes over ticks from before it was installed in Firefox", {
	timeout: 60_000,
}, async () => {
	const gitlab = await startFakeGitlab({ root: "/gitlab", stickyHeader: true });
	const browser = await puppeteer.launch({
		browser: "firefox",
		executablePath,
		headless: true,
	});
	try {
		const page = await browser.newPage();
		page.setDefaultTimeout(10_000);
		gitlab.push({ "a.ts": "a1", "b.ts": "b1", "c.ts": "c1" });
		await page.goto(gitlab.changesUrl);
		await page.waitForFunction(
			() => document.querySelectorAll("diff-file").length === 3,
		);
		await page.evaluate(() => {
			const ids = [...document.querySelectorAll<HTMLElement>("diff-file")]
				.slice(0, 2)
				.map((file) => file.dataset.codeReviewId);
			const mrPath = location.pathname.replace(/\/diffs$/, "");
			localStorage.setItem(`code-review-${mrPath}`, JSON.stringify(ids));
		});
		gitlab.push({ "a.ts": "a2", "b.ts": "b1", "c.ts": "c1" });

		await browser.installExtension(
			await prepareExtension("firefox-mv3", "http://127.0.0.1/*"),
		);
		await page.reload();
		await page.locator(".gir-tab a").click();
		await page
			.locator(
				"::-p-text(2 files to review: 1 changed since your last look, 1 not viewed yet.)",
			)
			.wait();
		await page.locator("::-p-text(only new: a2)").wait();
		await page.locator("::-p-text(1 unchanged file hidden)").wait();
	} finally {
		await browser.close();
		await gitlab.close();
	}
});

it("restores progress from Firefox's sync storage", {
	timeout: 60_000,
}, async () => {
	const gitlab = await startFakeGitlab({ root: "/gitlab" });
	const extension = await prepareExtension("firefox-mv3", "http://127.0.0.1/*");
	// Turns this browser into another one of the same user: what is synced stays, the rest goes.
	const background = join(extension, "background.js");
	await writeFile(
		background,
		`${await readFile(background, "utf8")}
browser.tabs.onUpdated.addListener(async (id, { url }) => {
	if (!url?.endsWith("#other-browser")) return;
	while (!Object.keys(await browser.storage.sync.get(null)).length)
		await new Promise((resolve) => setTimeout(resolve, 50));
	await browser.storage.local.clear();
	await browser.tabs.update(id, { url: url.replace("#other-browser", "#ready") });
});`,
	);
	const browser = await puppeteer.launch({
		browser: "firefox",
		executablePath,
		headless: true,
	});
	try {
		await browser.installExtension(extension);
		const page = await browser.newPage();
		page.setDefaultTimeout(10_000);
		gitlab.push({ "a.ts": "a1", "b.ts": "b1" });
		await page.goto(gitlab.changesUrl);
		await page.locator(".gir-tab a").click();
		await page.locator("::-p-text(2 files not viewed yet)").wait();
		const box = await page.waitForSelector("[data-viewed-checkbox]:enabled");
		await box?.click();
		await page.locator("::-p-text(1 file not viewed yet)").wait();
		await page.evaluate(() => {
			localStorage.clear();
			location.hash = "other-browser";
		});
		await page.waitForFunction(() => location.hash === "#ready");
		await page.reload();
		await page.locator("::-p-text(1 file not viewed yet)").wait();
		await page.locator("::-p-text(1 unchanged file hidden)").wait();
	} finally {
		await browser.close();
		await gitlab.close();
	}
});
