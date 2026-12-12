import React, { act } from "react";
import assert from "node:assert/strict";
import { test } from "node:test";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime.js";
import { MistakesScreen } from "../components/mistakes-screen.tsx";
import type { MistakeListItem, MistakesSnapshot, Subject } from "../src/core/index.ts";
import { mountPluginChrome } from "./helpers/plugin-chrome.tsx";

(globalThis as Record<string, unknown>).React = React;

const now = "2026-01-01T00:00:00.000Z";
const math: Subject = {
	id: "math", name: "Giải tích", instructions: "", defaultStudyMode: "deep", sources: [], createdAt: now, updatedAt: now,
};
const physics: Subject = { ...math, id: "physics", name: "Vật lý" };
const item: MistakeListItem = {
	id: "derivative", sessionId: "chat_math", messageId: "answer_1", sessionTitle: "Ôn đạo hàm", subjectId: math.id,
	question: "Tính đạo hàm của $x^2$.", userAnswer: "$x$", correctAnswer: "$2x$", coreGap: "Thiếu hệ số từ số mũ.",
	rule: "Nhân với số mũ trước khi giảm bậc.", topic: "Lũy thừa", status: "open", repeatCount: 1,
	errorType: "formula_error", verdict: "missed", createdAt: now, updatedAt: now,
};
const original: readonly MistakeListItem[] = [
	item,
	{ ...item, id: "integral", question: "Tính tích phân.", topic: "Tích phân", errorType: "concept_gap" },
	{ ...item, id: "resolved", question: "Tính giới hạn.", status: "resolved", verdict: "partly_correct" },
	{ ...item, id: "force", subjectId: physics.id, question: "Xác định lực.", topic: "Động lực học" },
	{ ...item, id: "unassigned", subjectId: null, question: "Xác định số nguyên." },
];

async function fixture({ failGeneration = false, holdMistake, failPrefetch, failGrade = false }: { failGeneration?: boolean; holdMistake?: string; failPrefetch?: string; failGrade?: boolean } = {}) {
	const pushed: string[] = [];
	const drills: unknown[] = [];
	const requests: string[] = [];
	const patches: unknown[] = [];
	const deleted: string[] = [];
	const answers: Array<{ id: string; selection: number }> = [];
	let cancelled = 0;
	const router = { bfcacheId: "mistakes", back() {}, forward() {}, refresh() {}, hmrRefresh() {}, replace() {}, async prefetch() {},
		push(href: string) { pushed.push(href); } };
	const rows = new Map(original.map((row) => [row.id, { ...row }]));
	const snapshot = (): MistakesSnapshot => {
		const mistakes = [...rows.values()];
		const open = mistakes.filter((row) => row.status === "open");
		return { mistakes, counts: { open: open.length, resolved: mistakes.length - open.length, openBySubject: {
			[math.id]: open.filter(({ subjectId }) => subjectId === math.id).length,
			[physics.id]: open.filter(({ subjectId }) => subjectId === physics.id).length,
		} } };
	};
	let finishScan: ((value: Response) => void) | undefined;
	const mounted = await mountPluginChrome({ activate() {} },
		<AppRouterContext.Provider value={router}><MistakesScreen initialConfigured /></AppRouterContext.Provider>, {
			pathname: "/mistakes",
			fetch: async (input, init) => {
				const url = String(input);
				requests.push(url);
				if (url === "/api/subjects") return Response.json({ subjects: [math, physics] });
				if (url === "/api/mistakes") return Response.json(snapshot());
				if (url === "/api/mistakes/scan") return new Promise<Response>((resolve) => { finishScan = resolve; });
				if (url === "/api/mistakes/drill" && init?.method === "POST") {
					const body = JSON.parse(String(init.body)) as { mistakeId: string; revisit: boolean };
					drills.push(body);
					if (failGeneration) { failGeneration = false; return new Response("<html>Bad Gateway</html>", { status: 502 }); }
					if (body.mistakeId === failPrefetch) { failPrefetch = undefined; return new Response(null, { status: 502 }); }
					if (body.mistakeId === holdMistake) return new Promise<Response>((_resolve, reject) => {
						init.signal?.addEventListener("abort", () => { cancelled++; reject(init.signal?.reason); }, { once: true });
					});
					return Response.json({ id: body.mistakeId, question: "Câu ôn mới", options: ["Một", "Hai", "Ba", "Bốn"] });
				}
				if (url === "/api/mistakes/drill" && init?.method === "PUT") {
					const body = JSON.parse(String(init.body)) as { id: string; selection: number };
					answers.push(body);
					if (failGrade) { failGrade = false; return new Response(null, { status: 502 }); }
					const passed = body.selection === 0;
					rows.get(body.id)!.status = passed ? "resolved" : "open";
					return Response.json({ passed, correctIndex: 0, explanation: "Giải thích bằng tiếng Việt." });
				}
				if (url.startsWith("/api/mistakes/") && init?.method === "PATCH") {
					const row = rows.get(url.split("/").at(-1)!)!;
					const patch = JSON.parse(String(init.body));
					patches.push(patch);
					Object.assign(row, patch);
					return Response.json({ mistake: row });
				}
				if (url.startsWith("/api/mistakes/") && init?.method === "DELETE") {
					const id = url.split("/").at(-1)!;
					deleted.push(id);
					rows.delete(id);
					return Response.json({ ok: true });
				}
				return new Response(null, { status: 404 });
			},
		});
	return {
		...mounted, pushed, drills, patches, requests, deleted, answers, rows,
		get cancelled() { return cancelled; },
		completeScan(created: number) {
			assert.ok(finishScan);
			finishScan(Response.json({ created }));
		},
	};
}

const cards = () => Array.from(document.querySelectorAll<HTMLElement>('[data-testid="mistake-card"]'));
const button = (label: string, container: ParentNode = document) => {
	const result = Array.from(container.querySelectorAll<HTMLButtonElement>("button"))
		.find((el) => el.textContent?.trim() === label || el.getAttribute("aria-label") === label);
	assert.ok(result, `Missing button: ${label}`);
	return result;
};

test("subject and workflow filters use the loaded snapshot and show counts for the selected scope", async () => {
	const f = await fixture();
	try {
		assert.equal(cards().length, 4);
		const reads = f.requests.filter((url) => url === "/api/mistakes").length;
		await f.click(button("Giải tích(2)"));
		assert.equal(cards().length, 2);
		assert.equal(button("Cần sửa (2)").getAttribute("aria-pressed"), "true");
		await f.click(button("Đã khắc phục (1)"));
		assert.match(cards()[0]!.textContent ?? "", /Tính giới hạn/);
		assert.equal(cards().length, 1);
		await f.click(button("Chưa phân môn(1)"));
		await f.click(button("Cần sửa (1)"));
		assert.match(cards()[0]!.textContent ?? "", /Xác định số nguyên/);
		assert.equal(cards().length, 1);
		assert.equal(f.requests.filter((url) => url === "/api/mistakes").length, reads);
	} finally { await f.close(); }
});

test("an expanded card renders three Markdown blocks, a source link and a working status action", async () => {
	const f = await fixture();
	try {
		const card = cards()[0]!;
		assert.equal(card.querySelectorAll('[data-testid="mistake-detail-block"]').length, 0);
		await f.click(button("Xem chi tiết lỗi", card));
		const blocks = Array.from(card.querySelectorAll('[data-testid="mistake-detail-block"]'));
		assert.equal(blocks.length, 3);
		assert.match(blocks[0]!.textContent ?? "", /Bạn trả lời.*Đáp án chuẩn/s);
		assert.match(blocks[1]!.textContent ?? "", /Điểm hổng cốt lõi.*Thiếu hệ số/s);
		assert.match(blocks[2]!.textContent ?? "", /Quy tắc nhớ nhanh.*Nhân với số mũ/s);
		assert.ok(card.querySelector(".katex"));
		assert.equal(card.querySelector('a[aria-label="Mở phiên gốc: Ôn đạo hàm"]')?.getAttribute("href"), "/chat/chat_math#message-answer_1");
		await f.click(button("Đánh dấu đã nắm", card));
		assert.deepEqual(f.patches, [{ status: "resolved" }]);
		await f.click(button("Đã khắc phục (2)"));
		assert.equal(cards().length, 2);
		const moved = cards().find((row) => row.textContent?.includes("Tính đạo hàm"))!;
		await f.click(button("Xem chi tiết lỗi", moved));
		assert.ok(button("Mở lại", moved));
	} finally { await f.close(); }
});

test("all open, subject and individual drills stay on /mistakes and persist one item at a time", async () => {
	const f = await fixture({ holdMistake: "integral" });
	try {
		await f.click(button("Ôn dồn lỗi (4)"));
		const drill = () => document.querySelector<HTMLElement>('[role="dialog"]')!;
		assert.match(drill().textContent!, /Lỗi 1\/4/);
		assert.deepEqual(f.drills.slice(0, 2), [
			{ mistakeId: "derivative", revisit: false }, { mistakeId: "integral", revisit: false },
		]);
		await f.click(button("Dừng ôn", drill()));
		await f.click(button("Giải tích(2)"));
		const card = cards()[0]!;
		await f.click(button("Xem chi tiết lỗi", card));
		await f.click(button("Luyện lại lỗi này", card));
		assert.match(drill().textContent!, /Lỗi 1\/1/);
		await f.click(button("B.Hai", drill()));
		await f.click(button("Kiểm tra đáp án", drill()));
		assert.match(drill().textContent!, /Chưa đúng.*Giải thích bằng tiếng Việt/s);
		assert.equal(f.rows.get("derivative")?.status, "open");
		await f.click(button("Hoàn tất", drill()));
		const error = document.querySelector<HTMLSelectElement>('select[aria-label="Dạng lỗi"]')!;
		await act(async () => {
			Array.from(error.options).find((option) => option.value === "formula_error")!.selected = true;
			error.dispatchEvent(new window.Event("change", { bubbles: true }));
		});
		assert.equal(cards().length, 1);
		await f.click(button("Ôn dồn lỗi môn này (2)"));
		assert.match(drill().textContent!, /Lỗi 1\/2/);
		await f.click(button("A.Một", drill()));
		await f.click(button("Kiểm tra đáp án", drill()));
		assert.equal(f.rows.get("derivative")?.status, "resolved");
		assert.ok(button("Giải tích(1)"));
		assert.ok(button("Tất cả(3)"));
		assert.match(drill().textContent!, /Đã đánh dấu lỗi này là đã khắc phục/);
		await f.click(button("Câu tiếp theo", drill()));
		assert.match(drill().textContent!, /Đang tạo câu ôn mới/);
		await f.click(button("Dừng ôn", drill()));
		assert.equal(drill(), null);
		assert.equal(f.cancelled, 2);
		assert.match(document.body.textContent!, /Đã ôn 1\/2 lỗi · Xử lý xong 1 lỗi/);
		assert.deepEqual(f.drills, [
			{ mistakeId: "derivative", revisit: false }, { mistakeId: "integral", revisit: false },
			{ mistakeId: "derivative", revisit: true },
			{ mistakeId: "derivative", revisit: false }, { mistakeId: "integral", revisit: false },
		]);
		assert.deepEqual(f.answers, [{ id: "derivative", selection: 1 }, { id: "derivative", selection: 0 }]);
		assert.deepEqual(f.rows.get("integral"), original[1]);
		assert.deepEqual(f.pushed, []);
		assert.ok(!f.requests.includes("/api/chats"));
	} finally { await f.close(); }
});

for (const failPrefetch of [undefined, "integral"]) {
	test(failPrefetch ? "failed prefetch retries only when the learner advances" : "completed prefetch is reused when the learner advances", async () => {
		const f = await fixture({ failPrefetch });
		const integralRequests = () => f.drills.filter((body) => (body as { mistakeId: string }).mistakeId === "integral").length;
		try {
			await f.click(button("Giải tích(2)"));
			await f.click(button("Ôn dồn lỗi môn này (2)"));
			const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
			assert.equal(integralRequests(), 1);
			assert.equal(dialog.querySelector('[role="alert"]'), null);
			await f.click(button("A.Một", dialog));
			await f.click(button("Kiểm tra đáp án", dialog));
			await f.click(button("Câu tiếp theo", dialog));
			assert.match(dialog.textContent!, /Lỗi 2\/2.*Câu ôn mới/s);
			assert.equal(integralRequests(), failPrefetch ? 2 : 1);
		} finally { await f.close(); }
	});
}

test("unmount aborts the pending prefetch without grading another mistake", async () => {
	const f = await fixture({ holdMistake: "integral" });
	try {
		await f.click(button("Ôn dồn lỗi (4)"));
		assert.equal(f.drills.length, 2);
	} finally { await f.close(); }
	assert.equal(f.cancelled, 1);
	assert.deepEqual(f.answers, []);
});

test("inline drill safely retries non-JSON errors and Escape cancels", async () => {
	const f = await fixture({ failGeneration: true, failGrade: true });
	try {
		await f.click(button("Ôn dồn lỗi (4)"));
		const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
		assert.equal(dialog.querySelector('[role="alert"]')?.textContent, "Chưa tạo được câu ôn. Hãy thử lại.");
		await f.click(button("Thử lại", dialog));
		await f.click(button("A.Một", dialog));
		await f.click(button("Kiểm tra đáp án", dialog));
		assert.equal(dialog.querySelector('[role="alert"]')?.textContent, "Chưa lưu được kết quả. Hãy gửi lại cùng đáp án.");
		assert.equal(button("B.Hai", dialog).disabled, true);
		await act(async () => {
			const event = Object.assign(new window.Event("keydown", { bubbles: true, cancelable: true }), { key: "Escape" });
			button("Dừng ôn", dialog).dispatchEvent(event);
		});
		assert.equal(document.querySelector('[role="dialog"]'), null);
		assert.match(document.body.textContent!, /Đã ôn 0\/4 lỗi/);
	} finally { await f.close(); }
});

test("old-session scan shows progress without blocking filters, then announces the result", async () => {
	const f = await fixture();
	try {
		await f.click(button("Quét phiên cũ"));
		assert.match(document.querySelector('[role="status"]')?.textContent ?? "", /Đang quét/);
		await f.click(button("Vật lý(1)"));
		assert.equal(cards().length, 1);
		await act(async () => { f.completeScan(3); });
		assert.match(document.querySelector('[role="status"]')?.textContent ?? "", /Đã thêm 3 lỗi mới/);
		assert.equal(f.requests.filter((url) => url === "/api/mistakes/scan").length, 1);
	} finally { await f.close(); }
});

test("deleting a mistake requires confirmation and refreshes the visible count", async () => {
	const f = await fixture();
	try {
		const card = cards()[0]!;
		await f.click(button("Xem chi tiết lỗi", card));
		await f.click(button("Xóa lỗi", card));
		assert.deepEqual(f.deleted, []);
		const dialog = document.querySelector('[role="dialog"][aria-label="Xóa lỗi"]');
		assert.ok(dialog);
		await f.click(button("Xóa lỗi", dialog));
		assert.deepEqual(f.deleted, ["derivative"]);
		assert.equal(cards().length, 3);
		assert.ok(button("Cần sửa (3)"));
	} finally { await f.close(); }
});
