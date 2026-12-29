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
