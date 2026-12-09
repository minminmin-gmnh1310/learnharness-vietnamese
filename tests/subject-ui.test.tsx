import React, { act } from "react";
import assert from "node:assert/strict";
import { it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import { Home } from "../components/home.tsx";
import { SessionRow } from "../components/sidebar.tsx";
import { buildSubjectSessionGroups, SubjectSidebarSection } from "../components/subject-sidebar.tsx";
import { SubjectWorkspace } from "../components/subject-workspace.tsx";
import { GraphCanvasRenderer } from "../components/graph-canvas.ts";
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
	const dataFeed = t.mock.method(GraphCanvasRenderer.prototype, "setData", () => {});
	t.mock.method(GraphCanvasRenderer.prototype, "setVisible", (ids: ReadonlySet<string> | null) => { visible = ids; });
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
			if (input === "/api/graph") { graphReads++; return Response.json(graph); }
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
		await choose(filter, physics.id);
		assert.deepEqual(visible, new Set(["shared", "physics"]));
		await choose(filter, "");
		assert.equal(visible, null);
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
