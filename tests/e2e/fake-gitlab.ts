import { createHash } from "node:crypto";
import { createServer } from "node:http";

type Files = Readonly<Record<string, string>>;
type Failure = Readonly<{ status: number; headers?: Record<string, string> }>;

const sha1 = (text: string) => createHash("sha1").update(text).digest("hex");
const escapeHtml = (text: string) =>
	text.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);

const PAGE_SCRIPT = `
const store = "code-review-" + JSON.parse(document.querySelector("[data-rapid-diffs]").dataset.appData).mr_path;
const ids = () => JSON.parse(localStorage.getItem(store) ?? "[]");
customElements.define("diff-file-mounted", class extends HTMLElement {
  connectedCallback() {
    const file = this.closest("diff-file");
    const article = file.querySelector("article");
    const box = file.querySelector("[data-viewed-checkbox]");
    const id = JSON.parse(file.dataset.fileData).code_review_id;
    box.disabled = false;
    box.checked = ids().includes(id);
    article.toggleAttribute("data-viewed", box.checked);
    box.addEventListener("click", () => {
      article.toggleAttribute("data-viewed", box.checked);
      localStorage.setItem(store, JSON.stringify(box.checked ? [...ids(), id] : ids().filter((i) => i !== id)));
    });
  }
});
// Like GitLab, only the first file is in the page; the others are streamed in later.
setTimeout(() => {
  const stream = document.createElement("streaming-element");
  document.querySelector("[data-diffs-list]").append(stream);
  setTimeout(() => stream.append(document.querySelector("#streamed").content), 300);
}, 300);`;

/** The header GitLab 19.6 adds later, with tabs of its own that appear on scrolling down. */
const STICKY_HEADER_SCRIPT = `
setTimeout(() => {
  const header = document.createElement("div");
  header.className = "merge-request-sticky-header";
  header.style = "position: fixed; top: 0; visibility: hidden; background: white";
  header.innerHTML = '<ul class="merge-request-tabs"><li><a class="gl-link !gl-py-4" data-action="show" href="#">Overview</a></li><li class="active"><a class="gl-link !gl-py-4" data-action="diffs" href="#">Changes</a></li></ul>';
  const tabs = document.querySelector(".merge-request-tabs");
  document.querySelector("#js-merge-sticky-header").replaceWith(header);
  new IntersectionObserver(([entry]) => {
    header.style.visibility = entry.isIntersecting ? "hidden" : "visible";
  }).observe(tabs);
}, 300);`;

/** A small stand-in for GitLab's merge request pages, answering with GitLab's shapes. */
export async function startFakeGitlab(
	options: {
		root?: string;
		rapidDiffs?: boolean;
		stickyHeader?: boolean;
		rewrite?: (html: string) => string;
	} = {},
) {
	const {
		root = "",
		rapidDiffs = true,
		stickyHeader = false,
		rewrite = (html) => html,
	} = options;
	const versions: Files[] = [];
	let listLimit = Number.POSITIVE_INFINITY;
	const failures = new Map<string, Failure[]>();
	const requests: string[] = [];
	const threads: { path: string; resolved: boolean }[] = [];
	const mrPath = `${root}/group/shop/-/merge_requests/7`;
	const head = (number: number) => sha1(`version ${number}`);
	const base = sha1("target");
	/** Versions from which on the target branch was newer, with the files only it changed then. */
	const targetMoves = new Map<number, readonly string[]>();
	const baseAt = (number: number) =>
		sha1(`target ${[...targetMoves.keys()].filter((n) => n <= number).length}`);
	/** The merge request's own text for a file: what it had before only the target changed it. */
	const ownText = (path: string, number: number): string | undefined =>
		targetMoves.get(number)?.includes(path)
			? ownText(path, number - 1)
			: versions[number - 1]?.[path];

	const changed = (to: number, since?: string) => {
		const now = versions[to - 1] ?? {};
		const then = since
			? versions.findIndex((_, i) => head(i + 1) === since)
			: -1;
		const before = versions[then] ?? {};
		return Object.entries(now).filter(([path, text]) => before[path] !== text);
	};

	const diffFile = (path: string, text: string, to: number, since = base) => {
		const id = sha1(path + text);
		const data = {
			viewer: "text_inline",
			old_path: path,
			new_path: path,
			code_review_id: id,
			diff_refs: { base_sha: since, start_sha: since, head_sha: head(to) },
		};
		return `<diff-file id="${sha1(path)}" data-code-review-id="${id}" data-file-data="${escapeHtml(JSON.stringify(data))}">
<article><div class="sticky"><header data-testid="rd-diff-file-header"><button class="toggle" aria-label="Show file contents"></button><h3>${escapeHtml(path)}</h3>
<label><input type="checkbox" data-viewed-checkbox disabled>Viewed</label></header></div>
<div data-file-body><pre>${escapeHtml(since === base ? text : `only new: ${text}`)}</pre></div></article>
<diff-file-mounted></diff-file-mounted></diff-file>`;
	};

	/** `commit` stands for a commit in the middle of the last push. */
	const page = (commit: string | null) => {
		const latest = versions.length;
		const appData = {
			diff_files_endpoint: `${mrPath}/diff_files_metadata?diff_id=${latest}`,
			diff_file_endpoint: `${mrPath}/diff_file?diff_id=${latest}`,
			mr_path: mrPath,
			show_whitespace: true,
			versions: {
				source_versions: versions
					.map((_, i) => ({
						id: i + 1,
						head_sha: head(i + 1),
						base_sha: baseAt(i + 1),
						is_merge_head: false,
					}))
					.reverse(),
			},
		};
		const list = changed(latest)
			.map(([path, text]) => diffFile(path, text, latest))
			.map((html) =>
				commit ? html.replaceAll(head(latest), sha1(commit)) : html,
			);
		const rows = changed(latest).map(
			([path]) =>
				`<div data-file-row="${sha1(path)}">${escapeHtml(path)}</div>`,
		);
		return `<!doctype html><html><head><title>Shop</title>
<style>.sticky, label { position: relative } label { z-index: 1 }
/* GitLab stretches the button that opens a file over everything in its header. */
.toggle::after { content: ""; position: absolute; inset: 0 }</style>
<script>window.gon={};gon.relative_url_root="${root}";gon.current_user_id=11;</script></head>
<body data-project-id="5"><div class="merge-request">
<div id="js-merge-sticky-header"></div><div class="merge-request-details"><ul class="merge-request-tabs">
<li class="notes-tab"><a data-action="show" href="${mrPath}">Overview</a></li>
<li class="diffs-tab active" data-testid="diffs-tab"><a data-action="diffs" href="${mrPath}/diffs">Changes</a></li></ul>
<div id="diffs">${
			rapidDiffs
				? `<article data-rapid-diffs data-app-data="${escapeHtml(JSON.stringify(appData))}">
<nav class="mr-tree-list">${rows.join("")}</nav><div data-diffs-list>${list[0] ?? ""}</div></article>
<template id="streamed">${list.slice(1).join("")}</template>
<script>${PAGE_SCRIPT}</script>`
				: "An older Changes page"
		}</div></div></div>${stickyHeader ? `<script>${STICKY_HEADER_SCRIPT}</script>` : ""}</body></html>`;
	};

	const answer = (
		type: string,
		body: string,
		headers: Record<string, string> = {},
	) => ({ body, headers: { "content-type": type, ...headers } });
	const answerFor = (route: string, url: URL) => {
		const to = Number(url.searchParams.get("diff_id"));
		const since = url.searchParams.get("start_sha") ?? undefined;
		if (route === "" || route === "/diffs")
			return answer(
				"text/html",
				rewrite(page(url.searchParams.get("commit_id"))),
			);
		if (route === "/diff_files_metadata") {
			const listed = changed(to, since).slice(0, since ? listLimit : undefined);
			const diff_files = listed.map(([path, text]) => ({
				old_path: path,
				new_path: path,
				file_hash: sha1(path),
				code_review_id: sha1(path + text),
			}));
			return answer("application/json", JSON.stringify({ diff_files }));
		}
		if (
			url.pathname === `${root}/api/v4/projects/5/merge_requests/7/discussions`
		) {
			// One per page, so that reading only the first page shows.
			const page = Number(url.searchParams.get("page"));
			const discussions = [undefined, ...threads].map((thread, i) => ({
				id: sha1(`thread ${i}`),
				individual_note: !thread,
				notes: [
					thread
						? {
								id: i,
								type: "DiffNote",
								resolvable: true,
								resolved: thread.resolved,
								position: { old_path: thread.path, new_path: thread.path },
							}
						: { id: i, type: null, resolvable: false },
				],
			}));
			const next = page < discussions.length ? String(page + 1) : "";
			return answer(
				"application/json",
				JSON.stringify(discussions.slice(page - 1, page)),
				{ "x-next-page": next },
			);
		}
		if (route === "/diff_file") {
			const match = changed(to, since).find(
				([path]) => path === url.searchParams.get("new_path"),
			);
			if (match)
				return answer("text/html", diffFile(match[0], match[1], to, since));
		}
		const version =
			/\/api\/v4\/projects\/5\/merge_requests\/7\/versions\/(\d+)$/.exec(
				url.pathname,
			)?.[1];
		if (version) {
			const diffs = Object.keys(versions[Number(version) - 1] ?? {}).map(
				(path) => ({
					old_path: path,
					new_path: path,
					a_mode: "100644",
					b_mode: "100644",
					collapsed: false,
					too_large: false,
					diff: `@@ -${version} +${version} @@\n-old\n+${ownText(path, Number(version))}\n`,
				}),
			);
			return answer("application/json", JSON.stringify({ diffs }));
		}
		if (url.pathname === `${root}/api/v4/projects/5/merge_requests/7`) {
			return answer(
				"application/json",
				JSON.stringify({ diff_refs: { head_sha: head(versions.length) } }),
			);
		}
		return undefined;
	};

	const server = createServer((request, response) => {
		const url = new URL(request.url ?? "/", "http://localhost");
		const route = url.pathname.replace(mrPath, "");
		requests.push(route + url.search);
		const failure = failures.get(route)?.shift();
		if (failure) {
			response.writeHead(failure.status, failure.headers).end();
			return;
		}
		const answer = answerFor(route, url);
		if (answer) response.writeHead(200, answer.headers).end(answer.body);
		else response.writeHead(404).end();
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const address = server.address();
	if (!address || typeof address === "string") throw new Error("no port");
	const origin = `http://127.0.0.1:${address.port}`;
	return {
		origin,
		instance: origin + root,
		changesUrl: `${origin}${mrPath}/diffs`,
		requests,
		comment: (path: string, { resolved = false } = {}) =>
			void threads.push({ path, resolved }),
		push: (files: Files) => void versions.push(files),
		/** Pushes a version rebased onto a newer target, which alone changed the files named. */
		rebase: (files: Files, onlyByTarget: readonly string[]) =>
			void targetMoves.set(versions.push(files), onlyByTarget),
		/** GitLab stops comparing versions after some number of files, without saying so. */
		cutComparisonsTo: (count: number) => {
			listLimit = count;
		},
		failNext: (route: string, ...answers: Failure[]) =>
			void failures.set(route, answers),
		close: () =>
			new Promise((resolve) => {
				server.close(resolve);
				server.closeAllConnections();
			}),
	};
}
