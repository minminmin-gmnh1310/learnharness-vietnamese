import React, { act } from "react";
import assert from "node:assert/strict";
import { it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import { Home } from "../components/home.tsx";
import { SessionRow } from "../components/sidebar.tsx";
import { buildSubjectSessionGroups, SubjectSidebarSection } from "../components/subject-sidebar.tsx";
import { SubjectWorkspace } from "../components/subject-workspace.tsx";
import { DeleteSessionDialog } from "../components/delete-session-dialog.tsx";
import { graphSnapshots, sourceSnapshots } from "../components/graph-snapshots.ts";
import { GraphCanvasRenderer } from "../components/graph-canvas.ts";
import { graphNodeCardData } from "../components/graph-view.tsx";
import type { ChatListItem, GraphSnapshot, Subject } from "../src/core/index.ts";
import { mountPluginChrome } from "./helpers/plugin-chrome.tsx";

(globalThis as Record<string, unknown>).React = React;

const math: Subject = {
	id: "sub_math", name: "Giải tích", instructions: "", sources: [], defaultStudyMode: "deep",
	createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z",
};
const physics: Subject = { ...math, id: "sub_physics", name: "Vật lý", defaultStudyMode: "fast" };
const subjects = [math, physics];

function chat(id: string, title: string, options: Partial<ChatListItem> = {}): ChatListItem {
	return {
		id, title, createdAt: math.createdAt, updatedAt: math.updatedAt,
		messageCount: 0, kind: "teach", phase: "probe", pendingProblem: false, pendingQuestion: false, busy: false, compacting: false,
		...options,
	};
}

it("renders subject folders with counts and keeps legacy sessions visible under Chưa phân môn", () => {
	const chats = [
		chat("lecture", "Đạo hàm", { subjectId: math.id }),
		chat("practice", "Đạo hàm thực hành", { subjectId: math.id, kind: "practice" }),
		chat("other", "Tích phân", { subjectId: math.id }),
		chat("legacy", "Đạo hàm phiên cũ"),
	];
	const { groups, unassigned } = buildSubjectSessionGroups(chats, subjects, undefined, {
		query: "Đạo hàm", include: ({ kind }) => kind === "teach",
	}, new Map());
	const renderSessions = (tree: typeof unassigned) => tree.map((row) => row.type === "session"
		? <SessionRow key={row.session.id} chat={row.session} active={false} onOpen={() => {}} />
		: null);
	const html = renderToStaticMarkup(
		<SubjectSidebarSection groups={groups} open onToggle={() => {}} isGroupOpen={(id) => id === math.id} onToggleGroup={() => {}}
			onCreate={() => {}} onStart={() => {}} onManage={() => {}} renderSessions={renderSessions}>
			{renderSessions(unassigned)}
		</SubjectSidebarSection>,
	);
	const { document } = parseHTML(html);
	const group = document.querySelector('[data-testid="subject-sidebar-group"]')!;
	assert.ok(group.textContent?.includes(math.name));
	assert.ok(group.querySelector('[aria-label="3 phiên"]'));
	assert.deepEqual(Array.from(group.querySelectorAll("[data-session-id]"), (row) => row.getAttribute("data-session-id")), ["lecture"]);
	assert.ok(group.querySelector('[aria-label="Bắt đầu chat mới trong Giải tích"]'));
	assert.ok(document.querySelector('[aria-label="Chưa phân môn"] [data-session-id="legacy"]'));
});

const node = (id: string, subjectIds?: string[]) => ({
	id, name: id, statement: id, subjectIds, aliases: [], provenance: [], createdAt: math.createdAt,
});
const nodes = [node("math", [math.id]), node("shared", [math.id, physics.id]), node("physics", [physics.id]), node("unassigned")];
const graph: GraphSnapshot = {
	nodes, propositions: nodes, edges: [], logicalEdges: [], impLinks: [], chains: [], sessions: {}, fileSources: {},
	nodeSessions: {}, clusters: [], positions: Object.fromEntries(nodes.map(({ id }, index) => [id, { x: index, y: index }])),
};

it("looks up an open Graph node's sessions and subject again after Trash refresh", () => {
	const nodeId = "shared";
	const snapshot: GraphSnapshot = { ...graph, nodeSessions: { [nodeId]: ["trashed", "kept"] },
		clusters: [{ id: `subject:${math.id}`, members: [nodeId], label: math.name }] };
	assert.deepEqual(graphNodeCardData(snapshot, nodeId)?.sourceIds, ["trashed", "kept"]);
	assert.equal(graphNodeCardData(snapshot, nodeId)?.subject, math.name);
	const refreshed: GraphSnapshot = { ...snapshot, nodeSessions: { [nodeId]: ["kept"] },
		clusters: [{ id: `subject:${physics.id}`, members: [nodeId], label: physics.name }] };
	assert.deepEqual(graphNodeCardData(refreshed, nodeId)?.sourceIds, ["kept"]);
	assert.equal(graphNodeCardData(refreshed, nodeId)?.subject, physics.name);
	assert.equal(graphNodeCardData({ ...refreshed, nodes: refreshed.nodes.filter(node => node.id !== nodeId) }, nodeId), null);
});

it("starts a Subject Graph sync, announces progress and warms both snapshots", async () => {
	let finish!: (response: Response) => void;
	const pending = new Promise<Response>((resolve) => { finish = resolve; });
	const calls: string[] = [];
	const refreshed = { ...graph, sessions: { refreshed: "Phiên vừa trích xuất" } };
	const directory = { organization: { version: 1, folders: [], placements: {} }, sources: [] };
	const f = await mountPluginChrome({ activate() {} }, <SubjectWorkspace subject={math} onClose={() => {}} onStart={() => {}} />, {
		fetch: async (input, init) => {
			calls.push(String(input));
			if (input === "/api/subjects/sub_math/sync-graph") {
				assert.equal(init?.method, "POST");
				return pending;
			}
			if (input === "/api/graph") return Response.json(refreshed);
			if (input === "/api/graph/sources") return Response.json(directory);
			return new Response(null, { status: 404 });
		},
	});
	try {
		const dialog = document.querySelector('[role="dialog"][aria-label="Cài đặt môn học"]')!;
		const button = Array.from(dialog.querySelectorAll<HTMLButtonElement>("button")).find(({ textContent }) => textContent === "Trích xuất & nối Graph")!;
		await f.click(button);
		assert.equal(button.disabled, true);
		assert.match(dialog.querySelector('[role="status"]')?.textContent ?? "", /Đang trích xuất và nối Graph môn học/);
		await act(async () => finish(Response.json({ summary: {
			extractedSessions: 2, skippedSessions: 4, importedSources: 1, addedNodes: 3, addedChains: 4, mergedDuplicates: 1,
			skippedFiles: [{ path: "D:/missing.pdf", reason: "missing", error: "Không tìm thấy tệp." }], issues: [],
		} })));
		assert.equal(button.disabled, false);
		assert.match(dialog.querySelector('[role="status"]')?.textContent ?? "", /2 phiên, 1 tệp.*3 nút mới, 4 liên kết mới, 1 nút trùng đã gộp/);
		assert.match(dialog.querySelector("details")?.textContent ?? "", /Không tìm thấy tệp/);
		assert.deepEqual(calls, ["/api/subjects/sub_math/notebook", "/api/subjects/sub_math/sync-graph", "/api/graph", "/api/graph/sources"]);
		assert.equal(graphSnapshots.peek()?.sessions.refreshed, "Phiên vừa trích xuất");
		assert.deepEqual(sourceSnapshots.peek(), directory);
	} finally { await f.close(); }
});

it("Subject Graph sync shows a Vietnamese error for non-JSON gateways and empty responses", async () => {
	const replies = [new Response("<html>Service Unavailable</html>", { status: 503 }), new Response(null, { status: 204 }),
		Response.json({ error: "Chưa có model phù hợp." }, { status: 503 })];
	const f = await mountPluginChrome({ activate() {} }, <SubjectWorkspace subject={math} onClose={() => {}} onStart={() => {}} />, {
		fetch: async (input, init) => {
			if (input === "/api/subjects/sub_math/notebook") return Response.json({ rawEntries: [], sourceFingerprint: "empty" });
			assert.equal(input, "/api/subjects/sub_math/sync-graph");
			assert.equal(init?.method, "POST");
			return replies.shift()!;
		},
	});
	try {
		const button = [...f.document.querySelectorAll("button")].find(({ textContent }) => textContent === "Trích xuất & nối Graph")!;
		for (const message of ["Không đồng bộ được Graph. Hãy thử lại.", "Không đồng bộ được Graph. Hãy thử lại.", "Chưa có model phù hợp."]) {
			await f.click(button);
			assert.equal(button.disabled, false);
			assert.equal(f.document.querySelector('[role="alert"]')?.textContent, message);
		}
		assert.equal(replies.length, 0);
	} finally { await f.close(); }
});

async function choose(select: HTMLSelectElement, value: string) {
	await act(async () => {
		const option = Array.from(select.options).find((option) => option.value === value);
		assert.ok(option);
		option.selected = true;
		select.dispatchEvent(new window.Event("change", { bubbles: true }));
	});
}

it("Home inherits the selected subject's study mode and lets the learner override or clear it", async () => {
	const f = await mountPluginChrome({ activate() {} }, <Home initialConfigured defaultStudyMode="balanced" rendering={false} />, {
		pathname: "/",
		fetch: async (input) => {
			if (input === "/api/subjects") return Response.json({ subjects });
			return new Response(null, { status: 404 });
		},
	});
	try {
		const select = document.querySelector<HTMLSelectElement>('select[aria-label="Môn học"]')!;
		const selectedMode = () => document.querySelector('[aria-label="Chế độ học"] [aria-pressed="true"]')?.textContent;
		assert.equal(selectedMode(), "Học cân bằng");
		await choose(select, math.id);
		assert.equal(selectedMode(), "Học sâu");
		const fast = Array.from(document.querySelectorAll<HTMLButtonElement>('[aria-label="Chế độ học"] button')).find((button) => button.textContent === "Học nhanh")!;
		await f.click(fast);
		assert.equal(selectedMode(), "Học nhanh");
		await choose(select, "");
		assert.equal(selectedMode(), "Học cân bằng");
	} finally { await f.close(); }
});

it("switches Graph visibility by subject without refetching or feeding new canvas data", async (t) => {
	let graphReads = 0;
	let visible: ReadonlySet<string> | null = null;
	let direct: ReadonlySet<string> | null = null;
	const mathEdge = { from: "math", to: "shared" };
	const physicsEdge = { from: "physics", to: "shared" };
	const linked: GraphSnapshot = { ...graph, edges: [mathEdge, physicsEdge], chains: [
		{ id: "arg_math", premises: [mathEdge.from], conclusion: mathEdge.to, createdAt: math.createdAt, provenance: [], subjectIds: [math.id] },
		{ id: "arg_physics", premises: [physicsEdge.from], conclusion: physicsEdge.to, createdAt: math.createdAt, provenance: [], subjectIds: [physics.id] },
	] };
	const dataFeed = t.mock.method(GraphCanvasRenderer.prototype, "setData", () => {});
	t.mock.method(GraphCanvasRenderer.prototype, "setVisible", (ids: ReadonlySet<string> | null, edges: ReadonlySet<string> | null) => { visible = ids; direct = edges; });
	t.mock.method(GraphCanvasRenderer.prototype, "setSettings", () => {});
	t.mock.method(GraphCanvasRenderer.prototype, "setRegionTuning", () => {});
	t.mock.method(GraphCanvasRenderer.prototype, "setPhysicsTuning", () => {});
	const f = await mountPluginChrome({ activate() {} }, <Home initialConfigured />, {
		pathname: "/",
		prepareDom(dom) {
			const saved = new Map(["Path2D", "ResizeObserver"].map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
			Object.assign(globalThis, { Path2D: class {}, ResizeObserver: class { observe() {} unobserve() {} disconnect() {} } });
			t.mock.method(dom.window.HTMLCanvasElement.prototype, "getContext", () => ({ setTransform() {} }));
			return () => {
				for (const [name, previous] of saved) {
					if (previous) Object.defineProperty(globalThis, name, previous); else Reflect.deleteProperty(globalThis, name);
				}
			};
		},
		fetch: async (input) => {
			if (input === "/api/subjects") return Response.json({ subjects });
			if (input === "/api/graph") { graphReads++; return Response.json(linked); }
			return new Response(null, { status: 404 });
		},
	});
	try {
		const filter = document.querySelector<HTMLSelectElement>('select[aria-label="Lọc Knowledge Graph theo môn học"]')!;
		assert.equal(filter.options[0]?.textContent, "Tất cả môn học");
		assert.equal(visible, null);
		const feeds = dataFeed.mock.callCount();
		assert.ok(feeds > 0);
		await choose(filter, math.id);
		assert.deepEqual(visible, new Set(["math", "shared"]));
		assert.deepEqual(direct, new Set(["math\0shared"]));
		await choose(filter, physics.id);
		assert.deepEqual(visible, new Set(["shared", "physics"]));
		assert.deepEqual(direct, new Set(["physics\0shared"]));
		await choose(filter, "");
		assert.equal(visible, null);
		assert.equal(direct, null);
		assert.equal(graphReads, 1);
		assert.equal(dataFeed.mock.callCount(), feeds);
	} finally { await f.close(); }
});

it("edits the source list via desktop paths and submits the updated subject", async () => {
	const subject = { ...math, sources: [{ id: "old", path: "D:/course/old.pdf", name: "Tài liệu cũ", addedAt: math.createdAt }] };
	let saved: unknown;
	let closed = false;
	const f = await mountPluginChrome({ activate() {} }, <SubjectWorkspace subject={subject} onClose={() => { closed = true; }} onStart={() => {}} />, {
		prepareDom(dom) {
			const previous = Object.getOwnPropertyDescriptor(dom.window, "lh");
			Object.defineProperty(dom.window, "lh", { configurable: true, value: { getPathForFile: (file: File) => `D:/course/${file.name}` } });
			return () => {
				if (previous) Object.defineProperty(dom.window, "lh", previous); else Reflect.deleteProperty(dom.window, "lh");
			};
		},
		fetch: async (url, init) => {
			assert.equal(url, "/api/subjects/sub_math");
			assert.equal(init?.method, "PATCH");
			saved = JSON.parse(String(init?.body));
			return Response.json({ subject });
		},
	});
	try {
		const dialog = document.querySelector('[role="dialog"][aria-label="Cài đặt môn học"]');
		assert.ok(dialog);
		const items = [...dialog.querySelectorAll("h2,h3,button")].map(element => element.textContent);
		const files = items.indexOf("Tài liệu dùng chung");
		for (const label of ["Trích xuất & nối Graph", "Vở ghi môn học", "Bắt đầu chat mới trong môn này"]) {
			assert.ok(items.indexOf(label) > 0 && items.indexOf(label) < files, label);
		}
		assert.ok(items.indexOf("Xóa môn học") > files);
		const list = [...dialog.querySelectorAll(".overflow-y-auto")].find(element => element.classList.contains("max-h-[260px]"));
		assert.ok(list?.querySelector('[aria-label="Gỡ Tài liệu cũ"]'));
		const dropZone = dialog.querySelector('input[type="file"]')?.parentElement;
		assert.ok(dropZone);
		await act(async () => {
			const drop = new window.Event("drop", { bubbles: true, cancelable: true });
			Object.defineProperty(drop, "dataTransfer", { value: { files: [new File(["notes"], "lecture.md")] } });
			dropZone.dispatchEvent(drop);
		});
		assert.ok(dialog.textContent?.includes("lecture.md"));
		const remove = dialog.querySelector<HTMLButtonElement>('[aria-label="Gỡ Tài liệu cũ"]');
		assert.ok(remove);
		await f.click(remove);
		await act(async () => {
			dialog.querySelector("form")?.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));
		});
		assert.deepEqual(saved, { name: math.name, instructions: "", defaultStudyMode: "deep", sources: [{ path: "D:/course/lecture.md" }] });
		assert.equal(closed, true);
	} finally { await f.close(); }
});

it("moving a session to Trash shows a Vietnamese fallback for a non-JSON failure", async () => {
	const f = await mountPluginChrome({ activate() {} }, <DeleteSessionDialog chat={chat("session", "Tên phiên")} onClose={() => {}} onDeleted={() => assert.fail()} />, {
		fetch: async (url, init) => {
			assert.equal(url, "/api/chats/session");
			assert.equal(init?.method, "DELETE");
			return new Response("<html>Bad Gateway</html>", { status: 502 });
		},
	});
	try {
		const button = [...f.document.querySelectorAll("button")].find(element => element.textContent === "Chuyển vào thùng rác");
		assert.ok(button);
		await f.click(button);
		assert.equal(f.document.querySelector('[role="alert"]')?.textContent, "Không chuyển được phiên vào thùng rác.");
		assert.equal(button.disabled, false);
	} finally { await f.close(); }
});
