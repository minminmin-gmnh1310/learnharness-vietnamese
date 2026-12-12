import React, { act } from "react";
import assert from "node:assert/strict";
import { it } from "node:test";
import { SubjectNotebook } from "../components/subject-notebook.tsx";
import type { CompiledSubjectNotebook, SubjectNotebookEntry, SubjectNotebookSnapshot } from "../src/core/subject-notebook.ts";
import { mountPluginChrome } from "./helpers/plugin-chrome.tsx";

(globalThis as Record<string, unknown>).React = React;
const start = "2026-01-01T00:00:00.000Z";
const later = "2026-01-02T00:00:00.000Z";
const rawEntries: SubjectNotebookEntry[] = [
	{ id: "e1", sessionId: "session_one", sessionTitle: "Bài đầu", sessionCreatedAt: start, timestamp: 1, sessionOrder: 1, title: "Kỳ vọng", markdown: "Dùng $E[X]$." },
	{ id: "e2", sessionId: "session_two", sessionTitle: "Bài sau", sessionCreatedAt: later, timestamp: 2, sessionOrder: 1, title: "Phương sai", markdown: "Dùng $x^2$." },
	{ id: "e3", sessionId: "session_two", sessionTitle: "Bài sau", sessionCreatedAt: later, timestamp: 3, sessionOrder: 2, title: "Độ lệch chuẩn", markdown: "Lấy căn bậc hai." },
];
const compiled: CompiledSubjectNotebook = {
	compiledMarkdown: "## Phần 1: Bản biên soạn cũ", compiledAt: start,
	sourceFingerprint: "initial", sourceEntryCount: 1,
};

for (const mode of ["fresh", "empty", "uncached", "stale"] as const) it(`Subject notebook on open: ${mode}`, async (t) => {
	let count = 0;
	let finish!: (value: Response) => void;
	const pending = new Promise<Response>(resolve => { finish = resolve; });
	const snapshot: SubjectNotebookSnapshot = { rawEntries: mode === "empty" ? [] : rawEntries, sourceFingerprint: "current",
		savedCompiled: mode === "stale" ? compiled : mode === "fresh" ? { ...compiled, sourceFingerprint: "current" } : null };
	const f = await mountPluginChrome({ activate() {} }, <SubjectNotebook subjectId="test" subjectName="Xác suất" />, {
		fetch: async (input, init) => {
			if (input === "/api/models") return Response.json({ models: [] });
			if (String(input).endsWith("/compile")) {
				assert.equal(init?.method, "POST");
				return ++count === 1 ? pending : Response.json({ compiled: { ...compiled, sourceFingerprint: "current", compiledMarkdown: "## Phần 1: Mới" } });
			}
			assert.equal(String(input), "/api/subjects/test/notebook");
			return Response.json(snapshot);
		},
	});
	const button = (label: string) => {
		const found = [...f.document.querySelectorAll<HTMLButtonElement>("button")].find(button => button.textContent?.includes(label));
		assert.ok(found, label);
		return found;
	};
	try {
		await f.click(button("Vở ghi môn học"));
		assert.equal(count, mode === "stale" || mode === "uncached" ? 1 : 0);
		if (mode === "empty") assert.match(f.document.body.textContent!, /chưa có ghi chú nào/);
		if (mode === "fresh" || mode === "stale") assert.match(f.document.body.textContent!, /Bản biên soạn cũ/);
		if (mode === "stale") {
			assert.match(f.document.body.textContent!, /Đang tự động cập nhật/);
			await f.click(button("Ghi chú gốc"));
			assert.match(f.document.body.textContent!, /Độ lệch chuẩn[\s\S]*Phương sai[\s\S]*Kỳ vọng/);
			assert.ok(f.document.querySelector('a[href="/chat/session_two"]'));
			assert.ok(f.document.querySelector(".katex"));
			await f.click(button("Theo bài học"));
			assert.match(f.document.body.textContent!, /Bài sau[\s\S]*1\. Phương sai[\s\S]*2\. Độ lệch chuẩn[\s\S]*Kỳ vọng/);
			const search = f.document.querySelector<HTMLInputElement>('input[aria-label="Tìm ghi chú"]')!;
			await act(async () => {
				search.value = "X^2";
				search.dispatchEvent(new window.Event("input", { bubbles: true }));
			});
			assert.equal(f.document.querySelectorAll("article").length, 1);
			assert.match(f.document.querySelector("article")!.textContent!, /Phương sai/);
			assert.equal(f.document.querySelector<HTMLSelectElement>("select")?.options.length, 3);
			let clipboard = "";
			const originalClipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");
			Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (value: string) => { clipboard = value; } } });
			let download: Blob | undefined;
			let file = "";
			t.mock.method(URL, "createObjectURL", (blob: Blob) => { download = blob; return "blob:fixture"; });
			t.mock.method(URL, "revokeObjectURL", () => {});
			const createElement = f.document.createElement.bind(f.document);
			const makeAnchor = t.mock.method(f.document, "createElement", (name: string) => {
				const element = createElement(name);
				if (name === "a") {
					const anchor = element as HTMLAnchorElement;
					anchor.click = () => { file = anchor.download; };
				}
				return element;
			});
			try {
				await f.click(button("Sao chép ghi chú"));
				assert.match(clipboard, /Phương sai[\s\S]*\$x\^2\$/);
				await f.click(button("Sao chép tất cả"));
				assert.match(clipboard, /Kỳ vọng[\s\S]*Phương sai[\s\S]*Độ lệch chuẩn/);
				await f.click(button("Xuất .md"));
				assert.equal(file, "xac-suat-vo-ghi-goc.md");
				assert.equal(await download?.text(), clipboard);
			} finally {
				makeAnchor.mock.restore();
				if (originalClipboard) Object.defineProperty(navigator, "clipboard", originalClipboard);
				else Reflect.deleteProperty(navigator, "clipboard");
			}
			await f.click(button("Bản biên soạn"));
			assert.equal(count, 1);
		}
		if (mode === "stale" || mode === "uncached") {
			await act(async () => finish(Response.json({ error: "Model tạm thời không khả dụng." }, { status: 503 })));
			assert.match(f.document.body.textContent!, /Model tạm thời không khả dụng/);
			assert.equal(count, 1);
			await f.click(button("Thử lại"));
			assert.equal(count, 2);
			assert.match(f.document.body.textContent!, /Phần 1: Mới/);
		}
	} finally {
		finish(Response.json({}));
		await f.close();
	}
});

it("shows a Vietnamese error for non-JSON 503 and retries on the next open", async () => {
	let attempts = 0;
	const f = await mountPluginChrome({ activate() {} }, <SubjectNotebook subjectId="test" subjectName="Xác suất" />, {
		fetch: async input => {
			if (input === "/api/models") return Response.json({ models: [] });
			if (!String(input).endsWith("/compile")) {
				return Response.json({ rawEntries, sourceFingerprint: "initial", savedCompiled: null });
			}
			if (++attempts === 1) return new Response("<html>Service Unavailable</html>", { status: 503 });
			return Response.json({ compiled });
		},
	});
	const button = (label: string) => {
		const found = [...f.document.querySelectorAll<HTMLButtonElement>("button")].find(button => button.textContent?.includes(label));
		assert.ok(found, label);
		return found;
	};
	try {
		await f.click(button("Vở ghi môn học"));
		assert.equal(f.document.querySelector('[role="alert"]')?.textContent, "Không biên soạn được vở ghi. Hãy thử lại.");
		assert.equal(attempts, 1);
		await f.click(button("Ghi chú gốc"));
		await f.click(button("Bản biên soạn"));
		assert.equal(attempts, 1);
		await f.click(button("Đóng"));
		await f.click(button("Vở ghi môn học"));
		assert.equal(attempts, 2);
		assert.equal(f.document.querySelector('[role="alert"]'), null);
		assert.match(f.document.body.textContent!, /Bản biên soạn cũ/);
	} finally {
		await f.close();
	}
});

it("refetches a matching notebook snapshot when notes change during compilation", async () => {
	let getCount = 0;
	let finishCompile!: (response: Response) => void;
	let finishRefresh!: (response: Response) => void;
	const compileResponse = new Promise<Response>(resolve => { finishCompile = resolve; });
	const freshResponse = new Promise<Response>(resolve => { finishRefresh = resolve; });
	const oldSnapshot: SubjectNotebookSnapshot = {
		rawEntries, sourceFingerprint: "before", savedCompiled: compiled,
	};
	const freshEntries = rawEntries.slice(1);
	const freshCompiled = { ...compiled, sourceFingerprint: "after", sourceEntryCount: 2, compiledMarkdown: "## Bản biên soạn mới" };
	const f = await mountPluginChrome({ activate() {} }, <SubjectNotebook subjectId="test" subjectName="Xác suất" />, {
		fetch: async input => {
			if (input === "/api/models") return Response.json({ models: [] });
			if (String(input).endsWith("/compile")) return compileResponse;
			return ++getCount <= 2 ? Response.json(oldSnapshot) : freshResponse;
		},
	});
	const button = (label: string) => {
		const found = [...f.document.querySelectorAll<HTMLButtonElement>("button")].find(button => button.textContent?.includes(label));
		assert.ok(found, label);
		return found;
	};
	try {
		await f.click(button("Vở ghi môn học"));
		await act(async () => finishCompile(Response.json({ compiled: freshCompiled })));
		assert.equal(getCount, 3);
		assert.match(f.document.body.textContent!, /Bản biên soạn cũ/);
		assert.equal(button("Ghi chú gốc").textContent, "Ghi chú gốc (3)");
		await f.click(button("Ghi chú gốc"));
		assert.equal(f.document.querySelectorAll("article").length, 3);
		const filter = f.document.querySelector<HTMLSelectElement>('select[aria-label="Lọc theo đoạn chat"]')!;
		await act(async () => {
			const option = [...filter.options].find(option => option.value === "session_one")!;
			option.selected = true;
			filter.dispatchEvent(new window.Event("change", { bubbles: true }));
		});
		assert.equal(f.document.querySelectorAll("article").length, 1);
		assert.match(f.document.querySelector("article")!.textContent!, /Kỳ vọng/);
		await act(async () => finishRefresh(Response.json({ rawEntries: freshEntries, sourceFingerprint: "after", savedCompiled: freshCompiled })));
		assert.equal(button("Ghi chú gốc").textContent, "Ghi chú gốc (2)");
		assert.equal(f.document.querySelector('select[aria-label="Lọc theo đoạn chat"]'), null);
		assert.equal(f.document.querySelectorAll("article").length, 2);
		assert.match(f.document.body.textContent!, /Độ lệch chuẩn/);
		await f.click(button("Bản biên soạn"));
		assert.match(f.document.body.textContent!, /Bản biên soạn mới/);
	} finally {
		finishCompile(Response.json({}));
		finishRefresh(Response.json({}));
		await f.close();
	}
});

it("shows the default model and remembers the exact compiler choice for rebuild, retry and auto-compile", async () => {
	const path = "/api/subjects/test/notebook";
	const model = { provider: "openrouter", id: "owner/guide:free" };
	const background = { provider: "genzshop", id: "genz-guide" };
	const chatGPT = { provider: "chatgpt", id: "gpt-5" };
	let savedModel: typeof model | undefined;
	const requests: unknown[] = [];
	let fingerprint = "current";
	const f = await mountPluginChrome({ activate() {} }, <SubjectNotebook key="first" subjectId="test" subjectName="Xác suất" studyMode="deep" />, {
		fetch: async (input, init) => {
			if (input === "/api/models") return Response.json({ models: [chatGPT, background, model], studyModels: {
				deep: { background: { provider: background.provider, model: background.id, reasoningEffort: "low" } },
			} });
			if (input === path && init?.method === "PUT") {
				savedModel = JSON.parse(String(init.body)).model ?? undefined;
				return Response.json({ model: savedModel ?? null });
			}
			if (input === path) return Response.json({ rawEntries, sourceFingerprint: fingerprint,
				compilerModel: savedModel, savedCompiled: { ...compiled, sourceFingerprint: "current" } });
			assert.equal(input, path + "/compile");
			requests.push(JSON.parse(String(init?.body)));
			if (requests.length === 1) return Response.json({ error: "Model đang bận." }, { status: 503 });
			return Response.json({ compiled: { ...compiled, sourceFingerprint: fingerprint } });
		},
	});
	const button = (label: string) => {
		const found = [...f.document.querySelectorAll<HTMLButtonElement>("button")].find(button => button.textContent?.includes(label));
		assert.ok(found, label);
		return found;
	};
	const select = () => [...f.document.querySelectorAll<HTMLSelectElement>('[role="dialog"] header select')];
	const choose = async (field: HTMLSelectElement, value: string) => act(async () => {
		const option = [...field.options].find(option => option.value === value);
		assert.ok(option, value);
		option.selected = true;
		field.dispatchEvent(new window.Event("change", { bubbles: true }));
	});
	try {
		await f.click(button("Vở ghi môn học"));
		assert.equal(requests.length, 0);
		assert.equal(select()[1]?.value, background.id);
		assert.ok(select()[0]?.closest("section")?.classList.contains("w-[min(92vw,69rem)]"));
		assert.ok([...select()[0]!.options].some(option => option.value === chatGPT.provider));
		await choose(select()[0]!, model.provider);
		assert.equal(button("Biên soạn lại").disabled, true);
		await choose(select()[1]!, model.id);
		await f.click(button("Biên soạn lại"));
		assert.match(f.document.body.textContent!, /Model đang bận/);
		await f.click(button("Thử lại"));
		fingerprint = "new-notes";
		await f.render(<SubjectNotebook key="second" subjectId="test" subjectName="Xác suất" studyMode="deep" />);
		await f.click(button("Vở ghi môn học"));
		assert.equal(select()[0]?.value, model.provider);
		assert.equal(select()[1]?.value, model.id);
		assert.deepEqual(requests, [{ force: true, model }, { force: true, model }, { force: false, model }]);
		await choose(select()[0]!, "");
		assert.equal(savedModel, undefined);
		assert.equal(select()[1]?.value, background.id);
	} finally { await f.close(); }
});
