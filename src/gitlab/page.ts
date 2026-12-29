import {
	InstanceUrl,
	type MergeRequestRef,
	MrIid,
	ProjectId,
	UserId,
} from "../domain/types.ts";

export const INCREMENTAL_PARAM = "incremental_review";

const MR_PATH = /^(.*\/-\/merge_requests\/(\d+))(?:\/|$)/;

export type MergeRequestPage = Readonly<{
	ref: MergeRequestRef;
	/** Path of the merge request, including any relative URL root. */
	mrPath: string;
}>;

export const isMergeRequestUrl = (url: URL) => MR_PATH.test(url.pathname);

export const isIncrementalUrl = (url: URL) =>
	isMergeRequestUrl(url) &&
	/\/diffs\/?$/.test(url.pathname) &&
	url.searchParams.has(INCREMENTAL_PARAM);

export const incrementalUrl = (page: MergeRequestPage, url: URL) =>
	`${url.origin}${page.mrPath}/diffs?${INCREMENTAL_PARAM}=1`;

export const changesUrl = (page: MergeRequestPage, url: URL) =>
	`${url.origin}${page.mrPath}/diffs`;

/** GitLab puts `window.gon` in an inline script, which an isolated script can only read as text. */
function gonValue(doc: Document, name: string): unknown {
	const pattern = new RegExp(`\\bgon\\.${name}=("(?:[^"\\\\]|\\\\.)*"|\\d+)`);
	for (const script of doc.scripts) {
		const value = script.src
			? undefined
			: pattern.exec(script.textContent ?? "")?.[1];
		if (value) return JSON.parse(value);
	}
	return undefined;
}

/** Undefined when this isn't a merge request seen by a signed-in GitLab user. */
export function readPage(
	doc: Document,
	url: URL,
): MergeRequestPage | undefined {
	const [, mrPath, iid] = MR_PATH.exec(url.pathname) ?? [];
	if (!mrPath) return undefined;
	const root = gonValue(doc, "relative_url_root");
	const instance = InstanceUrl.safeParse(
		url.origin + (typeof root === "string" ? root : ""),
	);
	const user = UserId.safeParse(gonValue(doc, "current_user_id"));
	const project = ProjectId.safeParse(doc.body.dataset.projectId);
	const mr = MrIid.safeParse(iid);
	if (!instance.success || !user.success || !project.success || !mr.success)
		return undefined;
	return {
		mrPath,
		ref: {
			instance: instance.data,
			user: user.data,
			project: project.data,
			iid: mr.data,
		},
	};
}
