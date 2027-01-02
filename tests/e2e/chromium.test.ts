import { type BrowserContext, chromium, type Page } from "playwright-core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { newProfile, prepareExtension } from "./extension.ts";
import { startFakeGitlab } from "./fake-gitlab.ts";

const executablePath = process.env.CHROMIUM_PATH ?? "/usr/bin/chromium-browser";
type Gitlab = Awaited<ReturnType<typeof startFakeGitlab>>;

let context: BrowserContext;
let gitlab: Gitlab;
let extension: string;
let profile: string;

const launch = async () => {
	context = await chromium.launchPersistentContext(profile, {
		executablePath,
		headless: true,
		args: [
			`--disable-extensions-except=${extension}`,
			`--load-extension=${extension}`,
		],
	});
	context.setDefaultTimeout(8000);
};

beforeEach(async () => {
	gitlab = await startFakeGitlab({ root: "/gitlab" });
	extension = await prepareExtension("chrome-mv3", "http://127.0.0.1/*");
	profile = await newProfile();
	await launch();
});

afterEach(async () => {
	await context.close();
	await gitlab.close();
});

const file = (page: Page, path: string) =>
	page
		.locator("diff-file")
		.filter({ has: page.getByRole("heading", { name: path, exact: true }) });
const tick = (page: Page, path: string) =>
	file(page, path).getByLabel("Viewed").click();
const summary = (page: Page) => page.getByRole("status");

const openIncremental = async (target: Gitlab = gitlab) => {
	const page = await context.newPage();
	await page.goto(target.changesUrl);
	await page.getByRole("link", { name: "Incremental changes" }).click();
	return page;
};

const reviewedOnce = async () => {
	gitlab.push({ "a.ts": "a1", "b.ts": "b1" });
	const page = await openIncremental();
	await summary(page).getByText("2 files not viewed yet").waitFor();
	await tick(page, "a.ts");
	await tick(page, "b.ts");
	await summary(page).getByText("Nothing changed").waitFor();
	gitlab.push({ "a.ts": "a2", "b.ts": "b1", "c.ts": "c1" });
	return page;
};

describe("incremental changes", { timeout: 40_000 }, () => {
	it("shows only what changed, also after a browser restart", async () => {
		await reviewedOnce();
		await context.close();
		await launch();
		const page = await openIncremental();
		await file(page, "a.ts").getByText("only new: a2").waitFor();
		await file(page, "a.ts")
			.getByText(/^Since 1 Jan 2030, \d\d:\d\d \(version 1\)$/)
			.waitFor();
		expect(await file(page, "b.ts").isVisible()).toBe(false);
		const opacityInTree = (name: string) =>
			page
				.locator(".mr-tree-list")
				.getByText(name)
				.evaluate((row) => Number(getComputedStyle(row).opacity));
		expect(await opacityInTree("a.ts")).toBe(1);
		expect(await opacityInTree("b.ts")).toBeLessThan(1);
		await file(page, "c.ts").getByText("c1").waitFor();
		await page.getByRole("button", { name: "Show", exact: true }).click();
		await file(page, "b.ts").waitFor();
	});

	it("compares files that GitLab streams in later", async () => {
		await reviewedOnce();
		gitlab.push({ "a.ts": "a1", "b.ts": "b2" });
		const page = await openIncremental();
		await file(page, "b.ts").getByText("only new: b2").waitFor();
	});

	it("keeps its tab in the header that appears on scrolling down", async () => {
		await gitlab.close();
		gitlab = await startFakeGitlab({ stickyHeader: true });
		const lines = "line\n".repeat(300);
		gitlab.push({ "a.ts": lines, "b.ts": lines });
		const page = await openIncremental();
		await summary(page).getByText("2 files not viewed yet").waitFor();
		const header = page.locator(".merge-request-sticky-header");
		const ours = header.getByRole("link", { name: "Incremental changes" });
		expect(await ours.isVisible()).toBe(false);
		await page.mouse.wheel(0, 2000);
		await ours.waitFor();
		expect(await header.locator("li.active").allTextContents()).toEqual([
			"Incremental changes",
		]);
		await header.getByRole("link", { name: "Changes", exact: true }).click();
		await page.waitForURL(gitlab.changesUrl);
		await page.mouse.wheel(0, 2000);
		await ours.click();
		await summary(page).getByText("2 files not viewed yet").waitFor();
	});

	it("keeps two instances apart", async () => {
		await reviewedOnce();
		const other = await startFakeGitlab();
		other.push({ "a.ts": "a1", "b.ts": "b1" });
		const page = await openIncremental(other);
		await summary(page).getByText("2 files not viewed yet").waitFor();
		await other.close();
	});

	it("updates another tab when a file is ticked", async () => {
		await reviewedOnce();
		const [first, second] = [await openIncremental(), await openIncremental()];
		await file(second, "a.ts").getByText("only new: a2").waitFor();
		await file(first, "a.ts").getByText("only new: a2").waitFor();
		await tick(first, "a.ts");
		await file(second, "a.ts").waitFor({ state: "hidden" });
		expect(await file(first, "a.ts").isVisible()).toBe(true);
		await tick(first, "a.ts");
		await file(second, "a.ts").getByText("only new: a2").waitFor();
	});

	it("takes over ticks made in GitLab before the extension was used", async () => {
		gitlab.push({ "a.ts": "a1", "b.ts": "b1", "c.ts": "c1" });
		const page = await context.newPage();
		await page.goto(gitlab.changesUrl);
		const ids = await Promise.all(
			["a.ts", "b.ts"].map((name) =>
				file(page, name).getAttribute("data-code-review-id"),
			),
		);
		await page.evaluate(
			([key, value]) => localStorage.setItem(key ?? "", value ?? ""),
			[
				`code-review-${new URL(gitlab.changesUrl).pathname.replace(/\/diffs$/, "")}`,
				JSON.stringify(ids),
			],
		);
		gitlab.push({ "a.ts": "a2", "b.ts": "b1", "c.ts": "c1" });
		gitlab.push({ "a.ts": "a3", "b.ts": "b1", "c.ts": "c1" });
		const incremental = await openIncremental();
		await file(incremental, "a.ts")
			.getByText(/^Since 1 Jan 2030, \d\d:\d\d \(version 1\)$/)
			.waitFor();
		await summary(incremental)
			.getByText(
				"2 files to review: 1 changed since your last look, 1 not viewed yet.",
			)
			.waitFor();
		expect(await file(incremental, "b.ts").isVisible()).toBe(false);

		const listRequests = () =>
			gitlab.requests.filter((r) => r.startsWith("/diff_files_metadata"))
				.length;
		const before = listRequests();
		await incremental.reload();
		await file(incremental, "a.ts")
			.getByText(/^Since 1 Jan 2030, \d\d:\d\d \(version 1\)$/)
			.waitFor();
		expect(listRequests() - before).toBe(3);
	});

	const reload = async (page: Page) => {
		await page.goto(`${gitlab.changesUrl}?incremental_review=1`);
		await summary(page)
			.getByText(/review|last look|not viewed/)
			.waitFor();
	};
	const viewedInChanges = (page: Page, name: string) =>
		file(page, name).getByLabel("Viewed").isChecked();

	it("agrees with GitLab's Changes tab in both directions", async () => {
		gitlab.push({ "a.ts": "a1", "b.ts": "b1", "c.ts": "c1" });
		const page = await context.newPage();
		await page.goto(gitlab.changesUrl);
		await tick(page, "a.ts");
		await tick(page, "b.ts");
		await reload(page);
		await summary(page).getByText("1 file not viewed yet.").waitFor();
		await tick(page, "c.ts");
		await summary(page).getByText("Nothing changed").waitFor();

		await page.goto(gitlab.changesUrl);
		await file(page, "c.ts").waitFor();
		for (const name of ["a.ts", "b.ts", "c.ts"])
			expect(await viewedInChanges(page, name)).toBe(true);

		gitlab.push({ "a.ts": "a2", "b.ts": "b2", "c.ts": "c1" });
		await page.goto(gitlab.changesUrl);
		await tick(page, "a.ts");
		await reload(page);
		await summary(page)
			.getByText("1 file changed since your last look.")
			.waitFor();
		await file(page, "b.ts").getByText("only new: b2").waitFor();
		expect(await file(page, "a.ts").isVisible()).toBe(false);

		await page.goto(gitlab.changesUrl);
		await tick(page, "a.ts");
		await reload(page);
		await file(page, "a.ts").getByText("only new: a2").waitFor();
	});

	it("continues with the progress of another browser", async () => {
		const worker = async () =>
			context.serviceWorkers()[0] ?? context.waitForEvent("serviceworker");
		const synced = async (): Promise<Record<string, unknown>> =>
			(await worker()).evaluate("chrome.storage.sync.get(null)");
		/** Does what the browser's sync does: carries the items over. */
		const receive = async (items: Record<string, unknown>) =>
			(await worker()).evaluate(
				`chrome.storage.sync.set(${JSON.stringify(items)})`,
			);
		const uploadedAfter = async (act: () => Promise<void>) => {
			const before = JSON.stringify(await synced());
			await act();
			await expect
				.poll(async () => JSON.stringify(await synced()), { timeout: 5000 })
				.not.toBe(before);
			return synced();
		};
		const profiles = [profile, await newProfile()];
		const switchTo = async (index: number) => {
			await context.close();
			profile = profiles[index] ?? profile;
			await launch();
		};

		gitlab.push({ "a.ts": "a1", "b.ts": "b1", "c.ts": "c1" });
		let page = await openIncremental();
		await summary(page).getByText("3 files not viewed yet").waitFor();
		await uploadedAfter(() => tick(page, "a.ts"));
		const first = await uploadedAfter(() => tick(page, "b.ts"));

		await switchTo(1);
		page = await openIncremental();
		const messages: string[] = [];
		page.on("console", (message) => messages.push(message.text()));
		await summary(page).getByText("3 files not viewed yet").waitFor();
		await receive(first);
		await summary(page).getByText("1 file not viewed yet").waitFor();
		expect(messages.join("\n")).toContain(
			"took over progress from another browser (files: 2)",
		);
		// GitLab writes back the ticks it knew when the page opened.
		const second = await uploadedAfter(() => tick(page, "c.ts"));
		await summary(page).getByText("Nothing changed").waitFor();
		await page.goto(gitlab.changesUrl);
		await file(page, "c.ts").waitFor();
		for (const name of ["a.ts", "b.ts", "c.ts"])
			expect(await viewedInChanges(page, name)).toBe(true);

		await uploadedAfter(() => tick(page, "a.ts"));
		const third = await synced();

		await switchTo(0);
		page = await openIncremental();
		await summary(page).getByText("1 file not viewed yet").waitFor();
		await receive(second);
		await summary(page).getByText("Nothing changed").waitFor();
		await receive(third);
		await summary(page).getByText("1 file not viewed yet").waitFor();
		await file(page, "a.ts").waitFor();
		// The tick this browser's GitLab still had must not bring the file back.
		await reload(page);
		await summary(page).getByText("1 file not viewed yet").waitFor();
		await reload(page);
		await summary(page).getByText("1 file not viewed yet").waitFor();
		await page.goto(gitlab.changesUrl);
		await file(page, "c.ts").waitFor();
		expect(await viewedInChanges(page, "a.ts")).toBe(false);
		expect(await viewedInChanges(page, "b.ts")).toBe(true);
	});

	it("keeps GitLab's own ticks when another browser's progress arrives", async () => {
		const inWorker = async (code: string): Promise<unknown> => {
			const worker =
				context.serviceWorkers()[0] ??
				(await context.waitForEvent("serviceworker"));
			return worker.evaluate(code);
		};
		const syncedFiles = async () =>
			Object.keys(Object(await inWorker("chrome.storage.sync.get(null)")));
		gitlab.push({ "a.ts": "a1", "b.ts": "b1", "c.ts": "c1" });
		let page = await context.newPage();
		await page.goto(gitlab.changesUrl);
		await tick(page, "c.ts");
		await expect.poll(syncedFiles).toHaveLength(1);
		const other = await inWorker("chrome.storage.sync.get(null)");
		await context.close();

		profile = await newProfile();
		await launch();
		page = await context.newPage();
		await page.goto(gitlab.changesUrl);
		await tick(page, "a.ts");
		await tick(page, "b.ts");
		await expect.poll(syncedFiles).toHaveLength(1);
		await inWorker(`chrome.storage.sync.set(${JSON.stringify(other)})`);
		await reload(page);
		await summary(page).getByText("Nothing changed").waitFor();
		await page.goto(gitlab.changesUrl);
		await file(page, "c.ts").waitFor();
		for (const name of ["a.ts", "b.ts", "c.ts"])
			expect(await viewedInChanges(page, name)).toBe(true);
	});

	it("doesn't ask again about files ticked commit by commit", async () => {
		await reviewedOnce();
		const page = await context.newPage();
		await page.goto(`${gitlab.changesUrl}?commit_id=middle`);
		await tick(page, "a.ts");
		await tick(page, "c.ts");
		await reload(page);
		await summary(page).getByText("Nothing changed").waitFor();
		expect(await page.getByRole("alert").count()).toBe(0);
	});

	it("explains once what a tick on a comparison covers", async () => {
		await reviewedOnce();
		const page = await context.newPage();
		await page.goto(`${gitlab.changesUrl}?start_sha=older`);
		await tick(page, "a.ts");
		await page
			.getByRole("alert")
			.getByText(/count as viewed up to 2 Jan 2030, .+ \(version 2\)/)
			.waitFor();
		await reload(page);
		await summary(page).getByText("1 file not viewed yet.").waitFor();
	});

	it("asks again about a file that returned to content ticked long ago", async () => {
		await reviewedOnce();
		let page = await openIncremental();
		await file(page, "a.ts").getByText("only new: a2").waitFor();
		await tick(page, "a.ts");
		gitlab.push({ "a.ts": "a1", "b.ts": "b1" });
		page = await openIncremental();
		await file(page, "a.ts").getByText("only new: a1").waitFor();
		expect(await file(page, "a.ts").getByLabel("Viewed").isChecked()).toBe(
			false,
		);
		await tick(page, "a.ts");
		await summary(page).getByText("Nothing changed").waitFor();
	});

	it("offers a retry when the file list can't be loaded", async () => {
		gitlab.push({ "a.ts": "a1" });
		gitlab.failNext("/diff_files_metadata", { status: 500 });
		const page = await openIncremental();
		await summary(page).getByText("could not be loaded").waitFor();
		expect(await file(page, "a.ts").isVisible()).toBe(false);
		await page.getByRole("button", { name: "Retry" }).click();
		await summary(page).getByText("1 file not viewed yet").waitFor();
	});

	it("keeps unchanged files with open threads", async () => {
		gitlab.push({ "a.ts": "a1", "b.ts": "b1", "c.ts": "c1", "d.ts": "d1" });
		const first = await openIncremental();
		await summary(first).getByText("4 files not viewed yet").waitFor();
		for (const name of ["a.ts", "b.ts", "c.ts", "d.ts"])
			await tick(first, name);
		await summary(first).getByText("Nothing changed").waitFor();
		gitlab.comment("a.ts");
		gitlab.comment("c.ts", { resolved: true });
		gitlab.comment("b.ts");
		gitlab.comment("b.ts");
		gitlab.push({ "a.ts": "a2", "b.ts": "b1", "c.ts": "c1", "d.ts": "d1" });

		const page = await openIncremental();
		await summary(page)
			.getByText("1 file changed since your last look.")
			.waitFor();
		await summary(page)
			.getByText("1 unchanged file has open threads.")
			.waitFor();
		await summary(page).getByText("2 unchanged files hidden.").waitFor();
		await file(page, "b.ts")
			.getByRole("link", { name: "2 open threads" })
			.waitFor();
		expect(await file(page, "b.ts").getByLabel("Viewed").isChecked()).toBe(
			true,
		);
		await file(page, "a.ts").getByText("only new: a2").waitFor();
		expect(await page.getByText("Unchanged", { exact: true }).count()).toBe(1);
		expect(await file(page, "c.ts").isVisible()).toBe(false);

		await page.getByRole("link", { name: "2 open threads" }).click();
		await page.waitForURL(gitlab.changesUrl.replace(/\/diffs$/, ""));
		await page.goBack();
		await file(page, "b.ts").getByText("2 open threads").waitFor();

		await tick(page, "b.ts");
		await summary(page).getByText("1 not viewed yet").waitFor();
		expect(await page.getByText("Unchanged", { exact: true }).count()).toBe(0);
	});

	it("opens the review when threads can't be checked", async () => {
		await reviewedOnce();
		const route = "/gitlab/api/v4/projects/5/merge_requests/7/discussions";
		gitlab.failNext(route, { status: 500 });
		const page = await openIncremental();
		await page
			.getByRole("alert")
			.getByText("Open threads could not be checked")
			.waitFor();
		await file(page, "a.ts").getByText("only new: a2").waitFor();

		gitlab.failNext(route, { status: 404 });
		await page.reload();
		await file(page, "a.ts").getByText("only new: a2").waitFor();
		expect(await page.getByRole("alert").count()).toBe(0);
	});

	const text = (...lines: string[]) => lines.join("\n");
	const viewedAll = async (...names: string[]) => {
		const page = await openIncremental();
		await summary(page).getByText("not viewed yet").waitFor();
		for (const name of names) await tick(page, name);
		await summary(page).getByText("Nothing changed").waitFor();
		await page.close();
	};
	const row = (page: Page, name: string, line: string) =>
		file(page, name)
			.locator("tr")
			.filter({ has: page.getByText(line, { exact: true }) });

	it("leaves out files that only the target branch changed", async () => {
		const target = text("1", "2", "3", "4", "5");
		gitlab.rebase(
			{
				"far.ts": `${target}\nmine`,
				"near.ts": `${target}\nmine`,
				"same.ts": "mine",
			},
			{ "far.ts": target, "near.ts": target },
		);
		await viewedAll("far.ts", "near.ts", "same.ts");
		const far = text("theirs", "1", "2", "3", "4", "5");
		const near = text("1", "2", "3", "theirs", "5");
		gitlab.rebase(
			{
				"far.ts": `${far}\nmine`,
				"near.ts": `${near}\nmine`,
				"same.ts": "mine",
			},
			{ "far.ts": far, "near.ts": near },
		);

		const page = await openIncremental();
		await summary(page)
			.getByText(
				"3 unchanged files hidden (2 changed only in the target branch).",
			)
			.waitFor();
		expect(await page.locator("diff-file:visible").count()).toBe(0);

		const route = "/gitlab/api/v4/projects/5/merge_requests/7/versions/2";
		gitlab.failNext(route, { status: 500 });
		await page.reload();
		await summary(page)
			.getByText("2 files changed since your last look.")
			.waitFor();
		await file(page, "far.ts")
			.getByText("May include target branch changes")
			.waitFor();
		await row(page, "far.ts", "theirs").waitFor();
		expect(await page.getByRole("alert").count()).toBe(0);
	});

	it("hides the target branch's lines in a file the author changed too", async () => {
		const target = text("1", "2", "3", "4", "5", "6", "7", "8", "9");
		gitlab.rebase({ "a.ts": `${target}\nmine` }, { "a.ts": target });
		await viewedAll("a.ts");
		// Twice, as in a stack whose lower part keeps changing.
		const once = target.replace("2", "theirs");
		gitlab.rebase({ "a.ts": `${once}\nmine` }, { "a.ts": once });
		const twice = once.replace("5", "theirs again");
		gitlab.rebase(
			{ "a.ts": `${twice.replace("8", "8\nfixed")}\nmine` },
			{ "a.ts": twice },
		);

		const page = await openIncremental();
		await row(page, "a.ts", "fixed").waitFor();
		const note = file(page, "a.ts").getByText("4 target branch lines");
		await note.waitFor();
		expect(await row(page, "a.ts", "theirs").isVisible()).toBe(false);
		expect(await row(page, "a.ts", "5").isVisible()).toBe(false);

		await file(page, "a.ts")
			.getByRole("button", { name: "Show target branch lines" })
			.click();
		await row(page, "a.ts", "theirs").waitFor();
		await row(page, "a.ts", "theirs again").waitFor();
		await file(page, "a.ts")
			.getByRole("button", { name: "Hide target branch lines" })
			.click();
		await row(page, "a.ts", "theirs").waitFor({ state: "hidden" });

		await row(page, "a.ts", "theirs").evaluate((line) => {
			const thread = document.createElement("tr");
			thread.dataset.discussionRow = "true";
			thread.innerHTML = "<td colspan=3>A comment</td>";
			line.after(thread);
		});
		await row(page, "a.ts", "theirs").waitFor();
		expect(await row(page, "a.ts", "theirs again").isVisible()).toBe(false);
	});

	it("shows a file in full when that is shorter than the changes", async () => {
		const target = text("1", "2", "3");
		const long = text("a", "b", "c", "d", "e", "f");
		gitlab.rebase({ "a.ts": `${target}\n${long}` }, { "a.ts": target });
		await viewedAll("a.ts");
		gitlab.rebase({ "a.ts": `${target}\nshort` }, { "a.ts": target });

		let page = await openIncremental();
		await file(page, "a.ts").getByText("Full diff").waitFor();
		await row(page, "a.ts", "short").waitFor();
		expect(await row(page, "a.ts", "a").count()).toBe(0);
		await tick(page, "a.ts");
		await summary(page).getByText("Nothing changed").waitFor();

		gitlab.rebase({ "a.ts": `${target}\nshort\nnext` }, { "a.ts": target });
		page = await openIncremental();
		await file(page, "a.ts")
			.getByText(/^Since 2 Jan 2030, \d\d:\d\d \(version 2\)$/)
			.waitFor();
		await row(page, "a.ts", "next").waitFor();
		expect(await row(page, "a.ts", "short").count()).toBeLessThan(2);
	});

	it("shows a changed file even if GitLab's comparison leaves it out", async () => {
		await reviewedOnce();
		gitlab.cutComparisonsTo(0);
		const page = await openIncremental();
		await file(page, "a.ts").getByText("only new: a2").waitFor();
		expect(await file(page, "b.ts").isVisible()).toBe(false);
	});

	it("opens the full file against the viewed version, and closes it", async () => {
		await reviewedOnce();
		const page = await openIncremental();
		const a = file(page, "a.ts");
		await a.getByText("only new: a2").waitFor();
		expect(await a.getByText("same 3").count()).toBe(0);
		await a.getByRole("button", { name: "Show full file" }).click();
		await a.getByText("same 3").waitFor();
		await a.getByText("only new: a2").waitFor();
		await a.getByText(/^Since 1 Jan 2030/).waitFor();
		await a.getByRole("button", { name: "Show changes only" }).click();
		await a.getByText("same 3").waitFor({ state: "detached" });
		await a.getByText("only new: a2").waitFor();
	});

	for (const reason of ["deleted", "generated"] as const)
		it(`leaves a ${reason} file closed until asked`, async () => {
			await reviewedOnce();
			gitlab.collapse("a.ts", reason);
			gitlab.collapse("c.ts", "large");
			const page = await openIncremental();
			const a = file(page, "a.ts");
			await summary(page).getByText("2 files to review").waitFor();
			await file(page, "c.ts").waitFor();
			expect(await a.getByText("only new: a2").count()).toBe(0);
			expect(
				gitlab.requests.filter((r) => r.startsWith("/diff_file?")),
			).toHaveLength(0);
			await a.getByRole("button", { name: "Show changes" }).click();
			await a.getByText("only new: a2").waitFor();
		});

	it("opens changed files that GitLab closed for the size of the merge request", async () => {
		await reviewedOnce();
		gitlab.collapse("a.ts", "large");
		const page = await openIncremental();
		await file(page, "a.ts").getByText("only new: a2").waitFor();
		expect(await page.getByText("1 file is collapsed").isVisible()).toBe(false);
		gitlab.leaveFilesOut();
		await page.reload();
		await file(page, "a.ts").getByText("only new: a2").waitFor();
		expect(await page.getByText("1 file is collapsed").isVisible()).toBe(true);
	});

	it("names viewed files that no longer differ from the target branch", async () => {
		gitlab.push({ "a.ts": "a1", "b.ts": "b1" });
		const page = await openIncremental();
		await summary(page).getByText("2 files not viewed yet").waitFor();
		for (const name of ["a.ts", "b.ts"]) await tick(page, name);
		await summary(page).getByText("Nothing changed").waitFor();
		gitlab.push({ "b.ts": "b1" });
		await page.reload();
		await summary(page)
			.getByText(
				"Viewed files that no longer differ from the target branch: a.ts.",
			)
			.waitFor();
	});

	it("offers a retry for a single file", async () => {
		await reviewedOnce();
		gitlab.failNext("/diff_file", { status: 502 });
		const page = await openIncremental();
		const failure = page.getByRole("alert").filter({ hasText: "a.ts" });
		await failure.getByText("502").waitFor();
		await failure.getByRole("button", { name: "Retry" }).click();
		await file(page, "a.ts").getByText("only new: a2").waitFor();
		expect(await failure.count()).toBe(0);
	});

	it("waits when GitLab asks it to slow down", async () => {
		await reviewedOnce();
		gitlab.failNext("/diff_file", {
			status: 429,
			headers: { "retry-after": "1" },
		});
		const page = await openIncremental();
		await file(page, "a.ts").getByText("only new: a2").waitFor();
		expect(
			gitlab.requests.filter((r) => r.startsWith("/diff_file?")),
		).toHaveLength(2);
	});

	it("says when a newer version was pushed", async () => {
		gitlab.push({ "a.ts": "a1" });
		const page = await openIncremental();
		await summary(page).getByText("1 file not viewed yet").waitFor();
		gitlab.push({ "a.ts": "a2" });
		await page.evaluate(() =>
			document.dispatchEvent(new Event("visibilitychange")),
		);
		await page.getByRole("alert").getByText("newer version").waitFor();
	});

	it("explains when GitLab has no supported Changes page", async () => {
		const old = await startFakeGitlab({ rapidDiffs: false });
		const page = await openIncremental(old);
		await summary(page).getByText("doesn't have the Changes page").waitFor();
		expect(await page.getByText("An older Changes page").isVisible()).toBe(
			true,
		);
		await old.close();
	});

	it("works on a host the user added, until access is taken away", async () => {
		// Access from the first launch stays granted when the build that asked for it is replaced by
		// the real one, where the same host is an optional permission.
		await context.close();
		await prepareExtension("chrome-mv3", undefined, extension);
		await launch();
		gitlab.push({ "a.ts": "a1" });
		const page = await context.newPage();
		const tab = page.getByRole("link", { name: "Incremental changes" });
		const tabsAfterLoad = async () => {
			await page.goto(gitlab.changesUrl);
			await page.waitForTimeout(200);
			return tab.count();
		};
		await expect.poll(tabsAfterLoad).toBe(1);
		await tab.click();
		await summary(page).getByText("1 file not viewed yet").waitFor();

		const worker =
			context.serviceWorkers()[0] ??
			(await context.waitForEvent("serviceworker"));
		await worker.evaluate(
			'chrome.permissions.remove({ origins: ["http://127.0.0.1/*"] })',
		);
		await expect.poll(tabsAfterLoad).toBe(0);
	});
});

describe("when a GitLab update changes the page", { timeout: 40_000 }, () => {
	const openChanged = async (rewrite: (html: string) => string) => {
		await gitlab.close();
		gitlab = await startFakeGitlab({ rewrite });
		gitlab.push({ "a.ts": "a1", "b.ts": "b1" });
		const page = await context.newPage();
		await page.goto(`${gitlab.changesUrl}?incremental_review=1`);
		return page;
	};
	const toast = (page: Page, text: string) =>
		page.getByRole("alert").getByText(text).waitFor();

	it("says when a tick could not be saved", async () => {
		const page = await openChanged((html) =>
			html.replaceAll('"data-viewed"', '"data-seen"'),
		);
		await summary(page).getByText("2 files not viewed yet").waitFor();
		await tick(page, "a.ts");
		await toast(page, "tick was not saved");
	});

	it("says when files can't be matched", async () => {
		const page = await openChanged((html) =>
			html.replaceAll('<diff-file id="', '<diff-file id="new-'),
		);
		await summary(page)
			.getByText("different from what this extension knows")
			.waitFor();
		expect(await file(page, "a.ts").isVisible()).toBe(true);
	});

	it("says when the file list is gone", async () => {
		const page = await openChanged((html) =>
			html.replaceAll("data-diffs-list", "data-file-list"),
		);
		await summary(page).getByText("doesn't have the Changes page").waitFor();
		expect(await file(page, "a.ts").isVisible()).toBe(true);
	});

	it("says when its tab can't be added", async () => {
		const page = await openChanged((html) =>
			html
				.replaceAll("diffs-tab", "changes-tab")
				.replaceAll('data-action="diffs"', 'data-action="changes"'),
		);
		await toast(page, "tab could not be added");
	});

	it("stays quiet when everything works", async () => {
		const page = await openChanged((html) => html);
		await summary(page).getByText("2 files not viewed yet").waitFor();
		await tick(page, "a.ts");
		await summary(page).getByText("1 file not viewed yet").waitFor();
		await page.waitForTimeout(3500);
		expect(await page.getByRole("alert").count()).toBe(0);
	});
});
