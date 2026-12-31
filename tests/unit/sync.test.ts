import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { fakeBrowser } from "wxt/testing/fake-browser";
import {
	InstanceUrl,
	MrIid,
	ProjectId,
	UserId,
} from "../../src/domain/types.ts";
import {
	createReviewStore,
	shareExistingProgress,
	startUploading,
} from "../../src/storage/reviews.ts";
import { path, review } from "./support.ts";

const mr = (iid = 3) => ({
	instance: InstanceUrl.parse("https://gitlab.example.com"),
	user: UserId.parse(1),
	project: ProjectId.parse(2),
	iid: MrIid.parse(iid),
});
const { local, sync } = fakeBrowser.storage;
const [a, b, c] = [path("src/a.ts"), path("src/b.ts"), path("src/ü|c.ts")];

let time: number;
const at = (value: number) => {
	time = value;
};
const settle = () => new Promise((resolve) => setTimeout(resolve, 30));

/** The local storage of each browser; only one is running at a time. */
let browsers: Map<string, Record<string, unknown>>;
let running: string;
const switchTo = async (name: string) => {
	await settle();
	browsers.set(running, await local.get(null));
	await local.clear();
	await settle();
	await local.set(browsers.get(name) ?? {});
	await settle();
	running = name;
};
const viewed = async (iid = 3) => {
	const store = createReviewStore(mr(iid));
	await store.download();
	const { logs } = await store.load();
	return Object.fromEntries(
		[...logs].map(([p, log]) => [p, log.map((r) => Number(r.diffId))]),
	);
};
const markViewed = async (file: typeof a, version: number, iid = 3) => {
	const store = createReviewStore(mr(iid));
	await store.download();
	await store.markViewed(file, {
		...review(version),
		viewedAt: new Date(time).toISOString(),
	});
	await settle();
};

beforeEach(() => {
	fakeBrowser.reset();
	local.getKeys = async () => Object.keys(await local.get(null));
	browsers = new Map();
	running = "desktop";
	at(1_900_000_000_000);
	vi.spyOn(Date, "now").mockImplementation(() => time);
	startUploading();
});
afterEach(() => vi.restoreAllMocks());

it("continues on another computer, including unticked files", async () => {
	await markViewed(a, 1);
	await markViewed(b, 1);
	await markViewed(c, 2);
	await switchTo("laptop");
	expect(await viewed()).toEqual({ [a]: [1], [b]: [1], [c]: [2] });
	await createReviewStore(mr()).undoViewed(a, review(1).diffId);
	await switchTo("desktop");
	expect(await viewed()).toEqual({ [b]: [1], [c]: [2] });
});

it("lets the last click win, even if a clock is wrong", async () => {
	await markViewed(a, 1);
	await switchTo("laptop");
	await viewed();
	at(time - 86_400_000);
	await markViewed(b, 1);
	await switchTo("desktop");
	expect(await viewed()).toEqual({ [a]: [1], [b]: [1] });
});

it("uploads newer progress again when a sync overwrites it with older", async () => {
	await markViewed(a, 1);
	const older = await sync.get(null);
	at(time + 1000);
	await markViewed(b, 1);
	await sync.set(older);
	await switchTo("laptop");
	expect(await viewed()).toEqual({ [a]: [1], [b]: [1] });
});

it("replaces older progress as a whole", async () => {
	await markViewed(a, 1);
	const fromDesktop = await sync.get(null);
	await sync.clear();
	await switchTo("laptop");
	await sync.clear();
	at(time + 1000);
	await markViewed(b, 2);
	const fromLaptop = await sync.get(null);
	expect(fromLaptop).not.toEqual(fromDesktop);
	await switchTo("desktop");
	expect(await viewed()).toEqual({ [b]: [2] });
});

it("never lets ticks taken over from GitLab replace progress", async () => {
	await markViewed(a, 1);
	const synced = await sync.get(null);
	await sync.clear();
	await switchTo("laptop");
	at(time + 1000);
	const store = createReviewStore(mr());
	await store.download();
	await store.markViewed(b, review(1), { takenOver: true });
	await settle();
	expect(await sync.get(null)).toEqual({});
	await sync.set(synced);
	expect(await viewed()).toEqual({ [a]: [1], [b]: [1] });
});

const existing = (file: string, version: number, day: string, iid = 3) => ({
	[`reviews|https://gitlab.example.com|1|2|${iid}|${file}`]: {
		v: 1,
		reviews: [{ ...review(version), viewedAt: `2020-01-${day}T00:00:00.000Z` }],
	},
});

it.each([
	{ desktop: "01", laptop: "02" },
	{ desktop: "02", laptop: "01" },
])(
	"combines progress from before there was sync ($desktop, $laptop)",
	async (day) => {
		await local.set(existing(a, 1, day.desktop));
		await viewed();
		await switchTo("laptop");
		await local.set({
			...existing(a, 2, day.laptop),
			...existing(b, 1, day.laptop),
		});
		expect(await viewed()).toEqual({ [a]: [2], [b]: [1] });
		await switchTo("desktop");
		expect(await viewed()).toEqual({ [a]: [1, 2], [b]: [1] });
		await createReviewStore(mr()).undoViewed(b, review(1).diffId);
		await switchTo("laptop");
		expect(await viewed()).toEqual({ [a]: [2] });
	},
);

it("shares existing progress without opening each merge request", async () => {
	await local.set({ ...existing(a, 1, "01", 5), ...existing(b, 2, "03", 6) });
	await shareExistingProgress();
	await switchTo("laptop");
	expect(await viewed(5)).toEqual({ [a]: [1] });
	expect(await viewed(6)).toEqual({ [b]: [2] });
	await createReviewStore(mr(5)).undoViewed(a, review(1).diffId);
	await switchTo("desktop");
	await shareExistingProgress();
	expect(await viewed(5)).toEqual({});
});

it.each(["01", "03"])(
	"combines what both shared before they met (%s)",
	async (day) => {
		await local.set(existing(a, 1, "02"));
		await shareExistingProgress();
		await settle();
		const fromDesktop = await sync.get(null);
		await switchTo("laptop");
		await sync.clear();
		await local.set(existing(b, 1, day));
		await shareExistingProgress();
		await settle();
		await sync.set(fromDesktop);
		await settle();
		await viewed();
		await switchTo("desktop");
		await viewed();
		await switchTo("laptop");
		expect(await viewed()).toEqual({ [a]: [1], [b]: [1] });
		await switchTo("desktop");
		expect(await viewed()).toEqual({ [a]: [1], [b]: [1] });
	},
);

it("combines progress that version 0.1.10 kept apart", async () => {
	const changedKey = "changed|https://gitlab.example.com|1|2|3";
	const from = (day: string) => Date.parse(`2020-01-${day}T00:00:00.000Z`);
	await local.set({ ...existing(a, 1, "01"), [changedKey]: from("01") });
	await switchTo("laptop");
	await local.set({ ...existing(b, 1, "02"), [changedKey]: from("02") });
	await shareExistingProgress();
	await switchTo("desktop");
	await shareExistingProgress();
	await viewed();
	await switchTo("laptop");
	expect(await viewed()).toEqual({ [a]: [1], [b]: [1] });
	await switchTo("desktop");
	expect(await viewed()).toEqual({ [a]: [1], [b]: [1] });
});

it("leaves synced data alone that it can't read", async () => {
	const key = "mr|https://gitlab.example.com|1|2|3|0";
	const future = { v: 2, something: "new" };
	await sync.set({ [key]: future });
	await markViewed(a, 1);
	expect(await sync.get(null)).toEqual({ [key]: future });
	expect(await viewed()).toEqual({ [a]: [1] });
});

const manyFiles = (count: number) =>
	Object.fromEntries(
		Array.from({ length: count }, (_, i) => [
			`reviews|https://gitlab.example.com|1|2|3|src/${Math.sin(i)}/file-${i}.ts`,
			{ v: 1, reviews: [review(1)] },
		]),
	);

it("splits large merge requests and waits for all parts", async () => {
	await local.set(manyFiles(1000));
	await markViewed(a, 1);
	const items = await sync.get(null);
	expect(Object.keys(items).length).toBeGreaterThan(1);
	for (const [key, value] of Object.entries(items))
		expect(key.length + JSON.stringify(value).length).toBeLessThan(8192);
	await switchTo("laptop");
	const [last = ""] = Object.keys(items).slice(-1);
	await sync.remove(last);
	expect(await viewed()).toEqual({});
	await sync.set({ [last]: items[last] });
	expect(Object.keys(await viewed()).length).toBe(1001);
});

it("drops the oldest merge requests when space runs out, but only from sync", async () => {
	const filler = (iid: number, itemAt: number) => ({
		[`mr|https://gitlab.example.com|1|2|${iid}|0`]: {
			v: 1,
			at: itemAt,
			parts: 1,
			data: "x".repeat(7500),
		},
	});
	await markViewed(b, 1, 50);
	for (let i = 0; i < 13; i++) await sync.set(filler(100 + i, time + 1000 + i));
	at(time + 100_000);
	await local.set(manyFiles(300));
	await markViewed(a, 1);
	const keys = Object.keys(await sync.get(null));
	expect(keys.some((key) => key.includes("|50|"))).toBe(false);
	expect(keys.some((key) => key.includes("|111|"))).toBe(true);
	expect(keys.some((key) => key.includes("|3|0"))).toBe(true);
	expect(await viewed(50)).toEqual({ [b]: [1] });
});
