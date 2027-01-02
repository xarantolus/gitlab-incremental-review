import {
	type ChangedFile,
	CodeReviewId,
	CommitSha,
	DiffId,
	FileHash,
	FilePath,
	type Review,
	type Version,
} from "../../src/domain/types.ts";

export const sha = (digit: number) => CommitSha.parse(String(digit).repeat(40));
export const path = (value: string) => FilePath.parse(value);

export const version = (number: number, base = 0): Version => ({
	id: DiffId.parse(number),
	headSha: sha(number),
	baseSha: sha(base),
	number,
	pushedAt: undefined,
});

export const file = (newPath: string, oldPath = newPath): ChangedFile => ({
	newPath: path(newPath),
	oldPath: path(oldPath),
	hash: FileHash.parse(Buffer.from(newPath).toString("hex")),
	codeReviewId: CodeReviewId.parse(`id-${newPath}`),
	changedLines: undefined,
	deleted: false,
});

export const review = (number: number): Review => ({
	headSha: sha(number),
	diffId: DiffId.parse(number),
	viewedAt: "2030-01-01T00:00:00.000Z",
});
