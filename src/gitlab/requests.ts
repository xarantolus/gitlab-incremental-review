import pLimit from "p-limit";
import { z } from "zod/mini";
import type { FilePatch, Patches } from "../domain/patches.ts";
import type { OpenThread } from "../domain/threads.ts";
import {
	type ChangedFile,
	CodeReviewId,
	CommitSha,
	type DiffId,
	FileHash,
	FilePath,
	type MergeRequestRef,
} from "../domain/types.ts";
import { log } from "../log.ts";
import type { DiffsApp } from "./diffs-app.ts";
import { URL_PARAM } from "./hooks.ts";

const TIMEOUT_MS = 30_000;
const PARALLEL_REQUESTS = 6;
const MAX_ATTEMPTS = 4;

export class RequestError extends Error {
	override readonly name = "RequestError";
	constructor(
		message: string,
		readonly status?: number,
	) {
		super(message);
	}
}

const limit = pLimit(PARALLEL_REQUESTS);

const sleep = (ms: number, signal: AbortSignal) =>
	new Promise<void>((resolve, reject) => {
		const timer = setTimeout(resolve, ms);
		signal.addEventListener("abort", () => {
			clearTimeout(timer);
			reject(signal.reason);
		});
	});

/** Which request it was, without the parts that name a file. */
const nameOf = (url: URL) => {
	const range = [URL_PARAM.version, URL_PARAM.since].flatMap((name) => {
		const value = url.searchParams.get(name);
		return value ? [`${name}=${value.slice(0, 12)}`] : [];
	});
	return [url.pathname, ...range].join(" ");
};

async function send(
	url: URL,
	accept: string,
	signal: AbortSignal,
): Promise<Response> {
	for (let attempt = 1; ; attempt++) {
		let response: Response;
		try {
			response = await fetch(url, {
				credentials: "include",
				headers: { accept, "x-requested-with": "XMLHttpRequest" },
				signal: AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]),
			});
		} catch (error) {
			signal.throwIfAborted();
			const timedOut =
				error instanceof DOMException && error.name === "TimeoutError";
			const message = timedOut
				? "GitLab took too long to answer."
				: "GitLab could not be reached.";
			log.warn(`${message} ${nameOf(url)}`, error);
			throw new RequestError(message);
		}
		if (response.ok) return response;
		const wait = Number(response.headers.get("retry-after"));
		if (response.status !== 429 || attempt === MAX_ATTEMPTS) {
			const message =
				`GitLab answered with ${response.status} ${response.statusText}`.trim();
			// It answers 404 for a file without changes, which is one of the things we ask.
			log[response.status === 404 ? "info" : "warn"](
				`${message}: ${nameOf(url)}`,
			);
			throw new RequestError(message, response.status);
		}
		log.info(`GitLab asked to slow down: ${nameOf(url)}`);
		await sleep((wait > 0 ? wait : 10 * attempt) * 1000, signal);
	}
}

const get = <T>(
	url: URL,
	accept: string,
	signal: AbortSignal,
	read: (r: Response) => Promise<T>,
) =>
	limit(async () => {
		signal.throwIfAborted();
		return read(await send(url, accept, signal));
	});

const getJson = (url: URL, signal: AbortSignal): Promise<unknown> =>
	get(url, "application/json", signal, (r) => r.json());

const DiffFile = z.pipe(
	z.object({
		old_path: FilePath,
		new_path: FilePath,
		file_hash: FileHash,
		code_review_id: CodeReviewId,
		added_lines: z.nullish(z.number()),
		removed_lines: z.nullish(z.number()),
		deleted_file: z._default(z.nullable(z.boolean()), false),
	}),
	z.transform(
		(f): ChangedFile => ({
			oldPath: f.old_path,
			newPath: f.new_path,
			hash: f.file_hash,
			codeReviewId: f.code_review_id,
			changedLines:
				typeof f.added_lines === "number" && typeof f.removed_lines === "number"
					? f.added_lines + f.removed_lines
					: undefined,
			deleted: f.deleted_file ?? false,
		}),
	),
);

type Range = Readonly<{ to: DiffId; since?: CommitSha }>;

function rangeUrl(endpoint: string, { to, since }: Range): URL {
	const url = new URL(endpoint, location.origin);
	url.searchParams.delete("diff_head");
	url.searchParams.set(URL_PARAM.version, String(to));
	if (since) url.searchParams.set(URL_PARAM.since, since);
	return url;
}

const FileList = z.object({
	diff_files: z.array(z.unknown()),
	diffs_stats: z.catch(
		z.optional(z.object({ real_size: z.string() })),
		undefined,
	),
	overflow: z.catch(z.optional(z.object({ diff_path: z.string() })), undefined),
});

export type FileList = Readonly<{
	files: readonly ChangedFile[];
	/** Whether all files are in the list. Very large merge requests have more than GitLab lists. */
	isComplete: boolean;
	/** Where GitLab offers the whole diff when it collapsed files for their number or size. */
	downloadPath: string | undefined;
}>;

export async function fetchFileList(
	app: DiffsApp,
	range: Range,
	signal: AbortSignal,
): Promise<FileList> {
	const body = FileList.safeParse(
		await getJson(rangeUrl(app.filesEndpoint, range), signal),
	);
	if (!body.success)
		throw new RequestError(
			"GitLab sent a file list this extension can't read.",
		);
	const files = body.data.diff_files.map((raw) => {
		const file = DiffFile.safeParse(raw);
		// Skipping a file would look like "nothing to review", so an unreadable one fails the list.
		if (!file.success)
			throw new RequestError("GitLab sent a file this extension can't read.");
		return file.data;
	});
	const size = body.data.diffs_stats?.real_size;
	return {
		files,
		isComplete: size !== undefined && !size.endsWith("+"),
		downloadPath: body.data.overflow?.diff_path,
	};
}

export const fetchChangedFiles = async (
	...request: Parameters<typeof fetchFileList>
): Promise<readonly ChangedFile[]> => (await fetchFileList(...request)).files;

export function fetchDiffFile(
	app: DiffsApp,
	request: Range &
		Readonly<{ file: ChangedFile; parallel: boolean; full?: boolean }>,
	signal: AbortSignal,
): Promise<string> {
	const url = rangeUrl(app.fileEndpoint, request);
	url.searchParams.set("old_path", request.file.oldPath);
	url.searchParams.set("new_path", request.file.newPath);
	url.searchParams.set(
		"ignore_whitespace_changes",
		String(!app.showWhitespace),
	);
	if (request.parallel) url.searchParams.set("view", "parallel");
	if (request.full) url.searchParams.set("full", "true");
	return get(url, "text/html", signal, (r) => r.text());
}

const Discussion = z.object({
	notes: z.array(
		z.object({
			resolvable: z._default(z.boolean(), false),
			resolved: z._default(z.boolean(), false),
			position: z.nullish(z.object({ old_path: FilePath, new_path: FilePath })),
		}),
	),
});

const apiUrl = (mr: MergeRequestRef, path = "") =>
	new URL(
		`${mr.instance}/api/v4/projects/${mr.project}/merge_requests/${mr.iid}${path}`,
	);

/** Unresolved threads on files. Empty where GitLab doesn't offer the list. */
export async function fetchOpenThreads(
	mr: MergeRequestRef,
	signal: AbortSignal,
): Promise<readonly OpenThread[]> {
	const threads: OpenThread[] = [];
	let next: string | null = "1";
	while (next) {
		const url = apiUrl(mr, "/discussions");
		url.searchParams.set("per_page", "100");
		url.searchParams.set("page", next);
		let page: Readonly<{ body: unknown; next: string | null }>;
		try {
			page = await get(url, "application/json", signal, async (r) => ({
				body: await r.json(),
				next: r.headers.get("x-next-page"),
			}));
		} catch (error) {
			const missing =
				error instanceof RequestError &&
				[403, 404, 501].includes(error.status ?? 0);
			if (missing) return [];
			throw error;
		}
		const discussions = z.array(z.unknown()).safeParse(page.body);
		if (!discussions.success)
			throw new RequestError("GitLab sent threads this extension can't read.");
		for (const raw of discussions.data) {
			const parsed = Discussion.safeParse(raw);
			if (!parsed.success) {
				log.warn("Skipped a discussion GitLab sent in an unknown shape.");
				continue;
			}
			const { notes } = parsed.data;
			const position = notes[0]?.position;
			if (position && notes.some((n) => n.resolvable && !n.resolved))
				threads.push({
					oldPath: position.old_path,
					newPath: position.new_path,
				});
		}
		next = page.next;
	}
	return threads;
}

const VersionDiffs = z.object({ diffs: z.array(z.unknown()) });
const VersionDiff = z.object({
	old_path: FilePath,
	new_path: FilePath,
	a_mode: z.string(),
	b_mode: z.string(),
	diff: z.string(),
	collapsed: z._default(z.nullable(z.boolean()), false),
	too_large: z._default(z.nullable(z.boolean()), false),
});

/** The merge request's own changes at one version. Files GitLab describes unclearly are left out. */
export async function fetchPatches(
	mr: MergeRequestRef,
	version: DiffId,
	signal: AbortSignal,
): Promise<Patches> {
	const body = VersionDiffs.safeParse(
		await getJson(apiUrl(mr, `/versions/${version}`), signal),
	);
	if (!body.success)
		throw new RequestError("GitLab sent a version this extension can't read.");
	const patches = new Map<FilePath, FilePatch>();
	for (const raw of body.data.diffs) {
		const { data } = VersionDiff.safeParse(raw);
		if (!data) continue;
		patches.set(data.new_path, {
			oldPath: data.old_path,
			newPath: data.new_path,
			oldMode: data.a_mode,
			newMode: data.b_mode,
			diff: data.collapsed || data.too_large ? undefined : data.diff,
		});
	}
	return patches;
}

const MergeRequest = z.object({ diff_refs: z.object({ head_sha: CommitSha }) });

/** The head of the newest version, or undefined if GitLab doesn't say. */
export async function fetchHead(
	mr: MergeRequestRef,
	signal: AbortSignal,
): Promise<CommitSha | undefined> {
	return MergeRequest.safeParse(await getJson(apiUrl(mr), signal)).data
		?.diff_refs.head_sha;
}
