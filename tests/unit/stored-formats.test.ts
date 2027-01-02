import { inflateRawSync } from "node:zlib";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { fakeBrowser } from "wxt/testing/fake-browser";
import {
	InstanceUrl,
	MrIid,
	ProjectId,
	UserId,
} from "../../src/domain/types.ts";
import { createReviewStore } from "../../src/storage/reviews.ts";
import {
	shareExistingProgress,
	startUploading,
} from "../../src/storage/upload.ts";
import { path, sha, version } from "./support.ts";

// Progress people already have is stored like this, so a change here needs a migration.
const mr = {
	instance: InstanceUrl.parse("https://gitlab.example.com/sub"),
	user: UserId.parse(1),
	project: ProjectId.parse(2),
	iid: MrIid.parse(3),
};
const key = "https://gitlab.example.com/sub|1|2|3";
const [a, b] = [path("src/a|1|2|3|.ts"), path("b.ts")];
const { local, sync } = fakeBrowser.storage;
const now = Date.parse("2030-01-01T00:00:00.000Z");
let uploads: ReturnType<typeof startUploading>;
const settle = async () => {
	for (let round = 0; round < 3; round++) {
		await new Promise((resolve) => setTimeout(resolve));
		await uploads.finished();
	}
};
const stored = (number: number) => ({
	headSha: sha(number),
	diffId: number,
	viewedAt: "2030-01-01T00:00:00.000Z",
});

beforeEach(() => {
	fakeBrowser.reset();
	local.getKeys = async () => Object.keys(await local.get(null));
	vi.spyOn(Date, "now").mockReturnValue(now);
});
afterEach(async () => {
	await settle();
	vi.restoreAllMocks();
});

it("keeps the way progress is stored and synced", async () => {
	uploads = startUploading();
	await shareExistingProgress();
	const store = createReviewStore(mr);
	await store.markViewed(a, version(1));
	await store.markViewed(b, version(2));
	await store.undoViewed(b, version(2).id);
	await store.setImported();
	await settle();

	expect(await local.get(null)).toEqual({
		"existing-progress-shared": true,
		[`imported|${key}`]: true,
		[`reviews|${key}|${a}`]: { v: 1, reviews: [stored(1)] },
		[`unticked|${key}|${b}`]: now + 1,
	});
	const synced = await sync.get(null);
	expect(synced).toEqual({
		[`mr|${key}|0`]: {
			v: 2,
			at: now + 1,
			parts: 1,
			id: expect.stringMatching(/^[0-9a-f]{8}$/),
			data: expect.any(String),
		},
	});
	const { data } = Object(synced[`mr|${key}|0`]);
	expect(
		JSON.parse(inflateRawSync(Buffer.from(data, "base64")).toString()),
	).toEqual({
		viewed: [{ headSha: sha(1), diffId: 1, files: [[a, now]] }],
		unticked: [[b, now + 1]],
	});

	await local.clear();
	await store.download();
	expect(await local.get(null)).toEqual({
		[`outdated-ticks|${key}`]: true,
		[`reviews|${key}|${a}`]: { v: 1, reviews: [stored(1)] },
		[`unticked|${key}|${b}`]: now + 1,
	});
});
