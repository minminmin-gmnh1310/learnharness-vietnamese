import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { createFauxCore, createProvider, fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import type { Mistake } from "../src/core/contracts/mistake.ts";

const scratch = fs.mkdtempDisposableSync(path.join(os.tmpdir(), "lh-inline-drill-"));
process.env.LH_DATA_DIR = path.join(scratch.path, "data");
process.env.LH_AUTH_FILE = path.join(scratch.path, "auth.json");
after(() => scratch.remove());
const { piModels } = await import("../src/agent/models.ts");
const { stores } = await import("../src/server/stores.ts");
const { backups } = await import("../src/server/backup-runtime.ts");
const { hasRunningMistakeReview, invalidateMistakeReview } = await import("../src/server/mistake-review.ts");
const { POST, PUT } = await import("../app/api/mistakes/drill/route.ts");
const { GET } = await import("../app/api/mistakes/route.ts");
const now = new Date().toISOString();
const subjectId = "sub_review";
stores.subjectStore.save({ id: subjectId, name: "Giải tích", instructions: "", defaultStudyMode: "deep", sources: [], createdAt: now, updatedAt: now });
const source = stores.chatStore.createChat("Bài gốc", undefined, undefined, subjectId);
const mistakes: Mistake[] = ["one", "two", "three"].map(id => ({
	id, sessionId: source.id, question: "Tính đạo hàm của 5x^2.", userAnswer: "5x", correctAnswer: "10x",
	topic: "Đạo hàm", coreGap: "Thiếu hệ số từ số mũ.", rule: "Nhân hệ số với số mũ.",
	verdict: "missed", errorType: "formula_error", status: "open", repeatCount: 1, createdAt: now, updatedAt: now,
}));
stores.mistakeStore.recordScan(mistakes.map(mistake => ({ fingerprint: mistake.id, mistake })));
const core = createFauxCore({});
const model = { ...core.getModel(), provider: "inline-practice-fixture", id: "fast-practice-fixture" };
piModels().setProvider(createProvider({ id: model.provider, models: [model], api: { stream: core.streamSimple, streamSimple: core.streamSimple },
	auth: { apiKey: { name: "fixture", resolve: async () => ({ auth: {} }) } } }));
stores.settingsStore.writeSettings({ version: 2, studyModels: {
	fast: { practice: { provider: model.provider, model: model.id, reasoningEffort: "low" } },
} });

const endpoint = "http://localhost/api/mistakes/drill";
const post = (mistakeId: string, revisit = false, signal?: AbortSignal) => POST(new Request(endpoint, {
	method: "POST", body: JSON.stringify({ mistakeId, revisit }), signal,
}));
const answer = (id: string, selection: number) => PUT(new Request(endpoint, { method: "PUT", body: JSON.stringify({ id, selection }) }));
const snapshot = async () => (await GET()).json();
const choice = (question: string) => fauxAssistantMessage([fauxToolCall("submit_review", {
	question, options: ["7x", "21x^2", "21x", "7x^3"], correctIndex: 1, explanation: "Nhân hệ số với số mũ và giảm bậc.",
})], { stopReason: "toolUse" });
const fresh = "Vận tốc tức thời của vật có quãng đường 7t^3 là bao nhiêu?";

test("inline review rejects reused wording and data, grades atomically per item without creating chats", async () => {
	const before = stores.chatStore.listChats();
	core.setResponses([choice(mistakes[0]!.question), choice("Tính tốc độ thay đổi của hàm 5t^2?")]);
	assert.equal((await post("one")).status, 502);
	assert.equal(stores.mistakeStore.get("one")?.review, undefined);
	assert.equal(hasRunningMistakeReview(), false);
	core.setResponses([context => {
		assert.match(JSON.stringify(context.messages), /Thiếu hệ số/);
		assert.doesNotMatch(JSON.stringify(context.messages), /Tính đạo hàm của 5x/);
		return choice(fresh);
	}]);
	const first = await post("one");
	assert.equal(first.status, 200, await first.clone().text());
	const card = await first.json();
	assert.deepEqual(Object.keys(card).sort(), ["id", "options", "question"]);
	assert.equal((await answer(card.id, 4)).status, 400);
	assert.equal(stores.mistakeStore.get("one")?.status, "open");
	const result = await answer(card.id, 1);
	assert.equal(result.status, 200);
	assert.equal((await result.json()).passed, true);
	assert.equal(stores.mistakeStore.get("one")?.status, "resolved");
	assert.equal(stores.mistakeStore.get("one")?.review?.attempts, 1);
	assert.equal((await snapshot()).counts.openBySubject[subjectId], 2);
	assert.equal((await answer(card.id, 1)).status, 200);
	assert.equal((await answer(card.id, 0)).status, 409);
	assert.equal(stores.mistakeStore.get("one")?.review?.attempts, 1);
	assert.equal((await post("one")).status, 409);
	core.setResponses([choice(fresh), choice("Nếu quãng đường là 8t^4, hãy chọn vận tốc tức thời.")]);
	const revisiting = await post("one", true);
	assert.equal(revisiting.status, 200, await revisiting.clone().text());
	const missed = await (await answer((await revisiting.json()).id, 0)).json();
	assert.equal(missed.passed, false);
	assert.match(missed.explanation, /giảm bậc/);
	assert.equal(stores.mistakeStore.get("one")?.status, "open");
	assert.equal(stores.mistakeStore.get("one")?.review?.attempts, 2);
	assert.equal(stores.mistakeStore.get("one")?.repeatCount, 1);
	assert.equal((await snapshot()).counts.openBySubject[subjectId], 3);
	assert.deepEqual(stores.mistakeStore.get("three"), mistakes[2]);
	assert.deepEqual(stores.chatStore.listChats(), before);
});

test("pending generation blocks backup restore, cancels cleanly, and old cards cannot write after invalidation", async () => {
	const started = Promise.withResolvers<void>();
	const finish = Promise.withResolvers<void>();
	const controller = new AbortController();
	core.setResponses([async () => {
		started.resolve();
		await finish.promise;
		return choice(fresh);
	}]);
	const pending = post("two", false, controller.signal);
	await started.promise;
	try {
		assert.equal(hasRunningMistakeReview(), true);
		await assert.rejects(backups.restore(Buffer.alloc(0)), { status: 409 });
		assert.equal((await post("two")).status, 409);
	} finally {
		controller.abort();
		finish.resolve();
	}
	assert.equal((await pending).status, 502);
	assert.equal(hasRunningMistakeReview(), false);
	assert.deepEqual(stores.mistakeStore.get("two"), mistakes[1]);
	core.setResponses([choice(fresh)]);
	const response = await post("two");
	assert.equal(response.status, 200, await response.clone().text());
	const card = await response.json();
	invalidateMistakeReview();
	assert.equal((await answer(card.id, 1)).status, 409);
	assert.deepEqual(stores.mistakeStore.get("two"), mistakes[1]);
});
