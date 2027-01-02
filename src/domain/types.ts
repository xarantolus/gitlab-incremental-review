import { z } from "zod/mini";

export const CommitSha = z
	.string()
	.check(z.regex(/^[0-9a-f]{40}([0-9a-f]{24})?$/))
	.brand<"CommitSha">();
export type CommitSha = z.infer<typeof CommitSha>;

export const DiffId = z.int().check(z.positive()).brand<"DiffId">();
export type DiffId = z.infer<typeof DiffId>;

export const FilePath = z.string().check(z.minLength(1)).brand<"FilePath">();
export type FilePath = z.infer<typeof FilePath>;

/** GitLab's hash of a file's path; the id of its diff element and tree row. */
export const FileHash = z
	.string()
	.check(z.regex(/^[0-9a-f]+$/))
	.brand<"FileHash">();
export type FileHash = z.infer<typeof FileHash>;

/** GitLab's id for "this file with this content", used by its own Viewed tick. */
export const CodeReviewId = z
	.string()
	.check(z.minLength(1))
	.brand<"CodeReviewId">();
export type CodeReviewId = z.infer<typeof CodeReviewId>;

/** Origin plus relative URL root, without a trailing slash. */
export const InstanceUrl = z
	.url({ protocol: /^https?$/ })
	.check(z.regex(/[^/]$/))
	.brand<"InstanceUrl">();
export type InstanceUrl = z.infer<typeof InstanceUrl>;

export const UserId = z.coerce
	.number()
	.check(z.int(), z.positive())
	.brand<"UserId">();
export type UserId = z.infer<typeof UserId>;

export const ProjectId = z.coerce
	.number()
	.check(z.int(), z.positive())
	.brand<"ProjectId">();
export type ProjectId = z.infer<typeof ProjectId>;

export const MrIid = z.coerce
	.number()
	.check(z.int(), z.positive())
	.brand<"MrIid">();
export type MrIid = z.infer<typeof MrIid>;

/** Path of a merge request's page, including any relative URL root. */
export const MrPath = z.string().check(z.minLength(1)).brand<"MrPath">();
export type MrPath = z.infer<typeof MrPath>;

export type MergeRequestRef = Readonly<{
	instance: InstanceUrl;
	user: UserId;
	project: ProjectId;
	iid: MrIid;
}>;

export type Version = Readonly<{
	id: DiffId;
	headSha: CommitSha;
	baseSha: CommitSha;
	/** Counted from 1 in the order the versions were pushed. */
	number: number;
	/** Undefined if GitLab doesn't say. */
	pushedAt: Date | undefined;
}>;

export type ChangedFile = Readonly<{
	oldPath: FilePath;
	newPath: FilePath;
	hash: FileHash;
	codeReviewId: CodeReviewId;
	/** Added plus removed; undefined if GitLab doesn't say. */
	changedLines: number | undefined;
	/** Whether the merge request deletes the file. */
	deleted: boolean;
}>;

export type Review = Readonly<{
	headSha: CommitSha;
	diffId: DiffId;
	viewedAt: string;
}>;

/** Oldest first; a file without reviews has no entry. */
export type ReviewLog = readonly [Review, ...Review[]];
export type ReviewLogs = ReadonlyMap<FilePath, ReviewLog>;
