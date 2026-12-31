import { z } from "zod/mini";
import {
	CodeReviewId,
	CommitSha,
	DiffId,
	MrPath,
	type Version,
} from "../domain/types.ts";
import { DIFFS_APP, URL_PARAM } from "./hooks.ts";

const SourceVersion = z.object({
	id: DiffId,
	head_sha: CommitSha,
	base_sha: CommitSha,
	is_merge_head: z._default(z.boolean(), false),
	created_at: z.catch(z.optional(z.iso.datetime({ offset: true })), undefined),
});

const AppData = z.object({
	diff_files_endpoint: z.string(),
	diff_file_endpoint: z.string(),
	mr_path: MrPath,
	show_whitespace: z._default(z.boolean(), true),
	versions: z.object({ source_versions: z.array(z.unknown()) }),
});

export type DiffsApp = Readonly<{
	filesEndpoint: string;
	fileEndpoint: string;
	mrPath: MrPath;
	showWhitespace: boolean;
	/** Newest first. */
	versions: readonly [Version, ...Version[]];
}>;

/** Reads the settings GitLab's Changes page starts from. */
export function readDiffsApp(doc: Document): DiffsApp | undefined {
	const raw = doc.querySelector<HTMLElement>(DIFFS_APP)?.dataset.appData;
	if (!raw) return undefined;
	const parsed = AppData.safeParse(JSON.parse(raw));
	if (!parsed.success) return undefined;
	const data = parsed.data;
	const pushed = data.versions.source_versions
		.flatMap((v) => SourceVersion.safeParse(v).data ?? [])
		.filter((v) => !v.is_merge_head);
	const [latest, ...older] = pushed.map((v, index) => ({
		id: v.id,
		headSha: v.head_sha,
		baseSha: v.base_sha,
		number: pushed.length - index,
		pushedAt: v.created_at ? new Date(v.created_at) : undefined,
	}));
	if (!latest) return undefined;
	return {
		filesEndpoint: data.diff_files_endpoint,
		fileEndpoint: data.diff_file_endpoint,
		mrPath: data.mr_path,
		showWhitespace: data.show_whitespace,
		versions: [latest, ...older],
	};
}

/** The pushed version a diff on this page belongs to. */
export function displayedVersion(
	app: DiffsApp,
	headSha: CommitSha,
	url: URL,
): Version | undefined {
	const exact = app.versions.find((v) => v.headSha === headSha);
	if (exact) return exact;
	// GitLab may compare against a test merge with the target, whose head is no pushed version.
	const isDefaultView = !Object.values(URL_PARAM).some((p) =>
		url.searchParams.has(p),
	);
	return isDefaultView ? app.versions[0] : undefined;
}

/** Whether this page shows a single commit or a comparison of versions, not all of the changes. */
export const isPartialView = (url: URL) =>
	[URL_PARAM.commit, URL_PARAM.since].some((p) => url.searchParams.has(p));

const StoredIds = z.array(z.unknown());

const storageKey = (app: DiffsApp) => `code-review-${app.mrPath}`;

/** Ids of the file contents ticked as Viewed in GitLab itself. */
export function gitlabViewedIds(
	app: DiffsApp,
	storage: Storage,
): ReadonlySet<CodeReviewId> {
	try {
		const raw = storage.getItem(storageKey(app));
		const ids = StoredIds.safeParse(JSON.parse(raw ?? "[]")).data ?? [];
		return new Set(ids.flatMap((id) => CodeReviewId.safeParse(id).data ?? []));
	} catch {
		return new Set();
	}
}

/** GitLab reads these when a page opens, and overwrites them with what it read on each tick. */
export function setGitlabViewedIds(
	app: DiffsApp,
	storage: Storage,
	ids: ReadonlySet<CodeReviewId>,
): void {
	storage.setItem(storageKey(app), JSON.stringify([...ids]));
}
