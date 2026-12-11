import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { createFauxCore, fauxAssistantMessage, fauxToolCall, type AssistantMessage } from "@earendil-works/pi-ai";
import type { Mistake, MistakeFinding } from "../src/core/contracts/mistake.ts";
import type { LhMessage } from "../src/core/native-messages.ts";

const scratch = fs.mkdtempDisposableSync(path.join(os.tmpdir(), "lh-mistakes-"));
after(() => scratch.remove());
process.env.LH_DATA_DIR = path.join(scratch.path, "data");
process.env.LH_AUTH_FILE = path.join(scratch.path, "auth.json");
const { createMistakeStore } = await import("../src/store/mistakes.ts");
const { stores } = await import("../src/server/stores.ts");
const { createMistakeScanner, practiceMistakes } = await import("../src/server/mistakes.ts");
const { analyzeMistakes, mistakeEvidence } = await import("../src/agent/subagents/mistakes.ts");
const { composeInstructions } = await import("../src/agent/teacher-agent.ts");
const { newThinkingMessage } = await import("../src/core/native-messages.ts");
const mistakes = await import("../app/api/mistakes/route.ts");
const detail = await import("../app/api/mistakes/[id]/route.ts");
const scanRoute = await import("../app/api/mistakes/scan/route.ts");
const subjects = await import("../app/api/subjects/route.ts");
const chats = await import("../app/api/chats/route.ts");
const chatSettings = await import("../app/api/chats/[id]/settings/route.ts");

const finding: MistakeFinding = {
	coreGap: "Bạn đã nhầm đạo hàm của hàm bình phương.",
	rule: "Hạ số mũ xuống trước khi giảm số mũ đi một.",
	topic: "Quy tắc lũy thừa",
	verdict: "missed",
	errorType: "formula_error",
};
const base: Mistake = {
	...finding, id: "mistake_1", sessionId: "chat_1", messageId: "message_1",
	question: "Đạo hàm của $x^2$?", userAnswer: "$x$", correctAnswer: "$2x$",
	status: "open", repeatCount: 1, createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z",
};

const req = (method: string, body?: unknown) => new Request("http://localhost/api", {
	method, ...(body !== undefined && { body: JSON.stringify(body) }),
});
const context = (id: string) => ({ params: Promise.resolve({ id }) });

function quiz(id: string, correct = false): LhMessage {
	return {
		role: "toolResult", id, toolCallId: `call_${id}`, toolName: "quiz", timestamp: 1, isError: false, content: [],
		details: {
			kind: "quiz", questionText: base.question, correct, dontKnow: false, correctIndices: [2], answeredAt: base.createdAt,
			answers: [{ label: "$x$", value: "a", index: 1 }],
			options: [{ label: "$x$", index: 1 }, { label: "$2x$", index: 2 }],
		},
	};
}

test("mistake JSONL CRUD caches parsed reads and invalidates on size, mtime and writes", (t) => {
	const file = path.join(scratch.path, "store.jsonl");
	const store = createMistakeStore(file);
	assert.equal(store.recordScan([{ fingerprint: "fp", mistake: base }]), 1);
	const spy = t.mock.method(fs, "readFileSync");
	assert.deepEqual(store.list(), [base]);
	assert.deepEqual(store.list(), [base]);
	assert.equal(spy.mock.callCount(), 1);

	const time = fs.statSync(file).mtime;
	const next = { ...base, topic: "Đạo hàm hàm số" };
	fs.writeFileSync(file, JSON.stringify({ fingerprint: "fp", mistake: next }) + "\n");
	fs.utimesSync(file, time, time);
	assert.equal(store.list()[0]?.topic, next.topic);
	assert.equal(spy.mock.callCount(), 2);
	fs.utimesSync(file, time, new Date(time.getTime() + 4000));
	store.list();
	assert.equal(spy.mock.callCount(), 3);

	assert.equal(store.update(base.id, { status: "resolved" })?.status, "resolved");
	assert.equal(store.list()[0]?.status, "resolved");
	assert.equal(store.update(base.id, { status: "open", repeatCount: 2 })?.repeatCount, 2);
	assert.equal(store.delete(base.id), true);
	assert.deepEqual(store.list(), []);
	assert.equal(store.delete(base.id), false);
	assert.equal(store.recordScan([{ fingerprint: "fp", mistake: base }]), 0);
	assert.deepEqual([...store.scanned()], ["fp"]);
});

test("manual and automatic scans share durable checkpoints, including failures and deletes", async () => {
	const store = createMistakeStore(path.join(scratch.path, "scanner.jsonl"));
	const chat = stores.chatStore.createChat("Ôn đạo hàm");
	stores.chatStore.saveMessages(chat.id, [quiz("wrong"), quiz("correct", true)]);
	let calls = 0;
	const scan = createMistakeScanner({ chatStore: stores.chatStore, mistakeStore: store }, async (_id, items) => {
		assert.equal(items.length, 1);
		if (++calls === 1) throw Error("Temporary failure");
		return new Map([[0, finding]]);
	});
	await assert.rejects(scan(chat.id), /Temporary failure/);
	assert.equal(store.scanned().size, 0);
	assert.deepEqual(await Promise.all([scan(chat.id), scan(chat.id, { fromIndex: 0 })]), [1, 0]);
	assert.equal(store.list()[0]?.messageId, "wrong");
	store.delete(store.list()[0]!.id);
	assert.equal(await scan(chat.id), 0);
	assert.equal(calls, 2);
});

test("mistake analysis takes native assessed practice feedback and uses the configured inference seam", async () => {
	const assistant = (id: string, content: AssistantMessage["content"]): LhMessage => ({
		id, role: "assistant", api: "faux", provider: "fixture", model: "fixture", timestamp: 1, content,
		stopReason: "stop", usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
	});
	const practice = [
		assistant("problem", [{ type: "toolCall", id: "pose", name: "problem", arguments: { statement: base.question, modelSolution: "$2x$" } }]),
		{ id: "ack", role: "toolResult", toolCallId: "pose", toolName: "problem", timestamp: 1, isError: false, content: [] } satisfies LhMessage,
		newThinkingMessage("pose", "$x$"),
		assistant("assessment", [{ type: "text", text: "Thiếu hệ số 2." }]),
	];
	assert.deepEqual(mistakeEvidence(practice.slice(0, -1)), []);
	const evidence = mistakeEvidence(practice, 3);
	assert.equal(evidence[0]?.correctAnswer, "$2x$");
	assert.equal(evidence[0]?.feedback, "Thiếu hệ số 2.");
	assert.deepEqual(mistakeEvidence(practice, 4), []);
	const faux = createFauxCore({ tokenSize: { min: 64, max: 64 } });
	faux.setResponses([(ctx) => {
		assert.match(JSON.stringify(ctx.messages[0]), /tiếng Việt/);
		assert.match(JSON.stringify(ctx.messages), /\$2x\$/);
		return fauxAssistantMessage([fauxToolCall("submit_mistakes", { findings: [{ index: 0, ...finding }] })], { stopReason: "toolUse" });
	}]);
	assert.deepEqual(await analyzeMistakes("test_chat", evidence, { model: faux.getModel(), streamFn: faux.streamSimple }), new Map([[0, finding]]));
});

test("Mistakes API follows current Subject and Practice receives only the selected targets", async () => {
	async function subject(name: string): Promise<string> {
		const response = await subjects.POST(req("POST", { name, defaultStudyMode: "deep" }));
		assert.equal(response.status, 201);
		return (await response.json()).subject.id;
	}
	const first = await subject("Giải tích");
	const second = await subject("Vật lý");
	const chat = stores.chatStore.createChat("Đạo hàm", undefined, undefined, first);
	const other = stores.chatStore.createChat("Dao động", undefined, undefined, first);
	stores.mistakeStore.recordScan([
		{ fingerprint: "api-target", mistake: { ...base, sessionId: chat.id } },
		{ fingerprint: "api-other", mistake: { ...base, sessionId: other.id, id: "not_selected", topic: "Dao động cưỡng bức" } },
	]);
	const list = async () => (await mistakes.GET()).json();
	assert.equal((await list()).counts.openBySubject[first], 2);
	assert.equal((await chatSettings.PUT(req("PUT", { subjectId: second }), context(chat.id))).status, 200);
	assert.deepEqual((await list()).counts.openBySubject, { [first]: 1, [second]: 1 });
	assert.equal((await list()).mistakes.find((item: Mistake) => item.id === base.id).sessionTitle, "Đạo hàm");

	assert.equal((await detail.PATCH(req("PATCH", { repeatCount: -1 }), context(base.id))).status, 400);
	assert.equal((await detail.PATCH(req("PATCH", { status: "resolved" }), context(base.id))).status, 200);
	assert.equal((await list()).counts.resolved, 1);
	assert.equal((await detail.PATCH(req("PATCH", { status: "open", repeatCount: 3 }), context(base.id))).status, 200);
	assert.equal((await list()).counts.resolved, 0);

	assert.equal((await chats.POST(req("POST", { subjectId: first, mistakeIds: [base.id] }))).status, 400);
	const drill = await chats.POST(req("POST", { subjectId: second, mistakeIds: [] }));
	assert.equal(drill.status, 200);
	const saved = stores.chatStore.getChat((await drill.json()).id)!;
	assert.equal(saved.kind, "practice");
	assert.equal(saved.settings?.studyMode, "fast");
	assert.deepEqual(saved.mistakeIds, [base.id]);
	const targets = practiceMistakes(saved.mistakeIds);
	const prompt = composeInstructions("practice", undefined, "fast", undefined, targets);
	assert.match(prompt, /Bài luyện từ Sổ lỗi/);
	assert.match(prompt, /chỉ làm mẫu chẩn đoán/);
	assert.match(prompt, /Tuyệt đối không lặp nguyên đề, số liệu hay câu văn/);
	assert.match(prompt, /Luyện lại lỗi này.+Ôn dồn lỗi môn này/);
	assert.match(prompt, /same reasoning with fresh numbers or surface wording and the same structure/);
	assert.ok(prompt.includes(base.coreGap) && prompt.includes(base.rule));
	assert.doesNotMatch(prompt, /Dao động cưỡng bức/);
	assert.doesNotMatch(composeInstructions("teacher", undefined, "fast", undefined, targets), /Bài luyện từ Sổ lỗi/);
	const single = await chats.POST(req("POST", { mistakeIds: [base.id], studyMode: "deep" }));
	assert.equal(single.status, 200);
	assert.equal(stores.chatStore.getChat((await single.json()).id)?.settings?.studyMode, "deep");
	assert.equal((await detail.DELETE(req("DELETE"), context(base.id))).status, 200);
	assert.equal(stores.mistakeStore.scanned().has("api-target"), true);
});

test("scan route validates scope and reports a missing configured model only when work exists", async () => {
	assert.equal((await scanRoute.POST(req("POST", { sessionId: 1 }))).status, 400);
	assert.equal((await scanRoute.POST(req("POST", { sessionId: "unknown_chat" }))).status, 404);
	const chat = stores.chatStore.createChat("Empty");
	assert.deepEqual(await (await scanRoute.POST(req("POST", { sessionId: chat.id }))).json(), { created: 0 });
	stores.chatStore.saveMessages(chat.id, [quiz("not-yet-scanned")]);
	const response = await scanRoute.POST(req("POST", { sessionId: chat.id }));
	assert.equal(response.status, 503);
	assert.equal((await response.json()).code, "models_not_configured");
});
