import { z } from "zod/mini";
import { FilePath, type MergeRequestRef } from "../domain/types.ts";

/** Names a merge request, and who looks at it, in every stored key. */
export const MrKey = z
	.string()
	.check(z.regex(/^[^|]+\|\d+\|\d+\|\d+$/))
	.brand<"MrKey">();
export type MrKey = z.infer<typeof MrKey>;

export const mrKeyOf = (mr: MergeRequestRef): MrKey =>
	MrKey.parse(`${mr.instance}|${mr.user}|${mr.project}|${mr.iid}`);

/** For log messages. */
export function describeMr(mrKey: MrKey): string {
	const [instance, , project, iid] = mrKey.split("|");
	return `!${iid} (project ${project}, ${instance})`;
}

const FileKey = z.object({
	/** What was viewed, or when the file was last unticked. */
	record: z.enum(["reviews", "unticked"]),
	mrKey: MrKey,
	path: FilePath,
});
type FileKey = z.infer<typeof FileKey>;

export const fileKey = (
	record: FileKey["record"],
	mrKey: MrKey,
	path: FilePath,
) => `${record}|${mrKey}|${path}`;

export const parseFileKey = (key: string): FileKey | undefined =>
	FileKey.safeParse(
		/^(?<record>[^|]+)\|(?<mrKey>[^|]+\|\d+\|\d+\|\d+)\|(?<path>.+)$/s.exec(key)
			?.groups,
	).data;

/** Set once ticks from before the extension was used were taken over. */
export const importedKey = (mrKey: MrKey) => `imported|${mrKey}`;

/** Set while GitLab's own ticks don't show progress that came from another browser. */
export const outdatedTicksKey = (mrKey: MrKey) => `outdated-ticks|${mrKey}`;

/** Set once this browser has uploaded its progress from before there was sync. */
export const EXISTING_SHARED_KEY = "existing-progress-shared";

export const syncedKey = (mrKey: MrKey, part: number) => `mr|${mrKey}|${part}`;

/** The merge request a synced item belongs to. */
export const mrKeyOfSynced = (key: string): MrKey | undefined =>
	MrKey.safeParse(/^mr\|(.+)\|\d+$/.exec(key)?.[1]).data;
