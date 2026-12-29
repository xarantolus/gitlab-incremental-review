import { cp, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";

const Manifest = z.looseObject({
	content_scripts: z.array(z.looseObject({ matches: z.array(z.string()) })),
});

/** Copies a build. With `host`, the copy runs there without asking the user for access. */
export async function prepareExtension(
	build: "chrome-mv3" | "firefox-mv3",
	host?: string,
	folder?: string,
) {
	folder ??= await mkdtemp(join(tmpdir(), "gir-extension-"));
	await cp(`.output/${build}`, folder, { recursive: true });
	if (host) {
		const file = join(folder, "manifest.json");
		const manifest = Manifest.parse(JSON.parse(await readFile(file, "utf8")));
		for (const script of manifest.content_scripts) script.matches.push(host);
		await writeFile(
			file,
			JSON.stringify({ ...manifest, host_permissions: [host] }),
		);
	}
	return folder;
}

export const newProfile = () => mkdtemp(join(tmpdir(), "gir-profile-"));
