import { beforeEach, describe, expect, it, vi } from "vitest";
import { fakeBrowser } from "wxt/testing/fake-browser";
import {
	InstanceUrl,
	type MergeRequestRef,
	MrIid,
	ProjectId,
	UserId,
} from "../../src/domain/types.ts";
import { createReviewStore } from "../../src/storage/reviews.ts";
import { path, review, version } from "./support.ts";

const mr = (instance = "https://gitlab.example.com"): MergeRequestRef => ({
	instance: InstanceUrl.parse(instance),
	user: UserId.parse(1),
	project: ProjectId.parse(2),
	iid: MrIid.parse(3),
});
const a = path("src/a|b.ts");
const recordKey = "reviews|https://gitlab.example.com|1|2|3|src/a|b.ts";

const local = fakeBrowser.storage.local;

describe.each([
	{ browser: "a browser that can list keys", listsKeys: true },
	{ browser: "Firefox before 143", listsKeys: false },
])("review progress in $browser", ({ listsKeys }) => {
	beforeEach(() => {
		fakeBrowser.reset();
		if (listsKeys)
			local.getKeys = async () => Object.keys(await local.get(null));
		else Reflect.deleteProperty(local, "getKeys");
	});

	it("is there again in a new tab", async () => {
		await createReviewStore(mr()).markViewed(a, version(1));
		await createReviewStore(mr()).markViewed(a, version(2));
		const { logs } = await createReviewStore(mr()).load();
		expect(logs.get(a)?.map((r) => r.diffId)).toEqual([1, 2]);
	});

	it("returns to the previous review when the tick is taken back", async () => {
		const store = createReviewStore(mr());
		await store.markViewed(a, version(1));
		await store.markViewed(a, version(2));
		await store.undoViewed(a, review(2).diffId);
		expect((await store.load()).logs.get(a)?.map((r) => r.diffId)).toEqual([1]);
		await store.undoViewed(a, review(2).diffId);
		expect((await store.load()).logs.size).toBe(0);
	});

	it("isn't moved back from the page of an older version", async () => {
		const store = createReviewStore(mr());
		await store.markViewed(a, version(3));
		await store.markViewed(a, version(1));
		await store.undoViewed(a, review(1).diffId);
		expect((await store.load()).logs.get(a)?.map((r) => r.diffId)).toEqual([3]);
	});

	it("ends up as last clicked after quick ticking and unticking", async () => {
		const store = createReviewStore(mr());
		await Promise.all([
			store.markViewed(a, version(1)),
			store.undoViewed(a, review(1).diffId),
			store.markViewed(a, version(2)),
		]);
		expect((await store.load()).logs.get(a)?.map((r) => r.diffId)).toEqual([2]);
	});

	it("keeps the same ids on two instances apart", async () => {
		await createReviewStore(mr()).markViewed(a, version(1));
		for (const other of [
			"https://gitlab.com",
			"https://gitlab.example.com/gitlab",
		]) {
			expect((await createReviewStore(mr(other)).load()).logs.size).toBe(0);
		}
	});

	it("never overwrites a record it can't read", async () => {
		const broken = { v: 99, reviews: "from the future" };
		await fakeBrowser.storage.local.set({ [recordKey]: broken });
		const store = createReviewStore(mr());
		expect((await store.load()).unreadable).toEqual([a]);
		await expect(store.markViewed(a, version(1))).rejects.toThrow("Unreadable");
		await expect(store.undoViewed(a, review(1).diffId)).rejects.toThrow(
			"Unreadable",
		);
		expect((await fakeBrowser.storage.local.get(recordKey))[recordKey]).toEqual(
			broken,
		);
	});

	it("tells other tabs about changes to this merge request only", async () => {
		const changed = vi.fn();
		createReviewStore(mr()).subscribe(changed);
		await createReviewStore(mr("https://gitlab.com")).markViewed(a, version(1));
		expect(changed).not.toHaveBeenCalled();
		await createReviewStore(mr()).markViewed(a, version(1));
		expect(changed).toHaveBeenCalledOnce();
	});
});
