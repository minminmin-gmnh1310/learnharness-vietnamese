import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { createFauxCore, fauxAssistantMessage } from "@earendil-works/pi-ai";

const temp = fs.mkdtempDisposableSync(path.join(os.tmpdir(), "lh-wave2-"));
after(() => temp.remove());
process.env.LH_DATA_DIR = path.join(temp.path, "data");
process.env.LH_AUTH_FILE = path.join(temp.path, "auth.json");
const { stores } = await import("../src/server/stores.ts");
const { autoTitleSession, hasRunningAutoTitle, sanitizeAutoTitle } = await import("../src/server/auto-title.ts");
const { backups } = await import("../src/server/backup-runtime.ts");
const { POST } = await import("../app/api/chats/route.ts");
const { saveSubject } = await import("../src/server/subjects.ts");
const { newUserMessage } = await import("../src/core/native-messages.ts");
const post = (body: unknown) => POST(new Request("http://fixture/api/chats", { method: "POST", body: JSON.stringify(body) }));

test("Graph actions resolve current ownership and seed the exact proposition", async () => {
	const subject = saveSubject({ name: "Xác suất" });
	assert.ok(subject.ok);
	const source = stores.chatStore.createChat("Nguồn", undefined, undefined, subject.value.id);
	const standalone = stores.chatStore.createChat("Ngoài môn");
	const createdAt = new Date().toISOString();
	for (const [id, name, chatId] of [["mle", "Ước lượng MLE", source.id], ["like", "Hàm hợp lý", source.id], ["other", "Đồ thị", standalone.id]] as const) {
		stores.graphStore.appendNode({ id, name, statement: `Phát biểu ${name}`, aliases: [], createdAt, provenance: [{ chatId, messageId: "" }] });
	}
	stores.graphStore.appendChain({ id: "arg_mle", premises: ["like"], conclusion: "mle", createdAt, provenance: [{ chatId: source.id, messageId: "" }] });
	for (const kind of ["teach", "practice"] as const) {
		const response = await post({ graphNodeId: "mle", kind, studyMode: "fast", subjectId: "untrusted" });
		assert.equal(response.status, 200);
		const result = await response.json();
		assert.equal(result.subjectId, subject.value.id);
		assert.equal(result.title, `${kind === "teach" ? "Học sâu" : "Luyện tập"}: Ước lượng MLE`);
		if (kind === "teach") assert.match(result.openingPrompt, /Phát biểu Ước lượng MLE[\s\S]*Hàm hợp lý[\s\S]*trường hợp biên/);
		const record = stores.chatStore.getChat(result.id)!;
		assert.equal(record.kind ?? "teach", kind);
		assert.equal(record.settings?.studyMode, "fast");
		assert.equal(record.titleSource, "graph");
		assert.match(JSON.stringify(record.messages[0]), /"id":"mle"/);
		assert.equal(stores.chatStore.claimAutoTitle(record.id), false);
	}
	assert.equal((await (await post({ graphNodeId: "other", kind: "teach" })).json()).subjectId, null);
	assert.equal((await post({ graphNodeId: "deleted", kind: "practice" })).status, 404);
});

const core = createFauxCore({});
const engine = { model: core.getModel(), streamFn: core.streamSimple };
async function ordinary(complete = true) {
	const { id } = await (await post({ title: "Mình muốn học về Bayes" })).json();
	stores.chatStore.saveMessages(id, [newUserMessage("Mình muốn học về Bayes"), ...(complete ? [{ ...fauxAssistantMessage("Ta dùng xác suất có điều kiện."), id: "opening" }] : [])]);
	return id as string;
}

test("titles require the opening exchange and claim only once across concurrent settlements", async () => {
	assert.equal(sanitizeAutoTitle('**“Chủ đề: Phân loại bằng Bayes.”**\nGiải thích thêm'), "Phân loại bằng Bayes");
	assert.equal(sanitizeAutoTitle("Ước lượng tham số theo phương pháp hợp lý cực đại"), "Ước lượng tham số theo phương pháp hợp");
	assert.equal(sanitizeAutoTitle("Bayes"), null);
	let calls = 0;
	const generate = async (_engine: unknown, context: string) => {
		calls++;
		assert.match(context, /Bayes.*xác suất có điều kiện/);
		return "Tìm hiểu về phân loại Bayes";
	};
	await autoTitleSession(await ordinary(false), () => engine, generate);
	assert.equal(calls, 0);
	const id = await ordinary();
	await Promise.all([autoTitleSession(id, () => engine, generate), autoTitleSession(id, () => engine, generate)]);
	assert.equal(calls, 1);
	assert.equal(stores.chatStore.getChat(id)?.title, "phân loại Bayes");
	assert.equal(stores.chatStore.getChat(id)?.titleSource, "auto");
});

test("manual renames win during generation and a failed attempt keeps the fallback", async () => {
	const id = await ordinary();
	await autoTitleSession(id, () => engine, async () => {
		stores.chatStore.renameChat(id, "Tựa đề của mình");
		return "Phân loại bằng Bayes";
	});
	assert.equal(stores.chatStore.getChat(id)?.title, "Tựa đề của mình");
	assert.equal(stores.chatStore.getChat(id)?.titleSource, "manual");
	const failed = await ordinary();
	await autoTitleSession(failed, () => engine, async () => { throw new Error("Offline"); });
	let calls = 0;
	await autoTitleSession(failed, () => engine, async () => { calls++; return "Phân loại bằng Bayes"; });
	assert.equal(calls, 0);
	assert.equal(stores.chatStore.getChat(failed)?.title, "Mình muốn học về Bayes");
});

test("auto-title waits to claim until a non-ChatGPT engine is available", async (t) => {
	const id = await ordinary();
	const claim = t.mock.method(stores.chatStore, "claimAutoTitle");
	const before = stores.chatStore.getChat(id);
	const generate = t.mock.fn(async () => "Phân loại bằng Bayes");
	await autoTitleSession(id, () => undefined, generate);
	await autoTitleSession(id, () => ({ ...engine, model: { ...engine.model, provider: "chatgpt" } }), generate);
	assert.deepEqual(stores.chatStore.getChat(id), before);
	assert.equal(claim.mock.callCount(), 0);
	assert.equal(generate.mock.callCount(), 0);
	await autoTitleSession(id, () => engine, generate);
	assert.equal(claim.mock.callCount(), 1);
	assert.equal(generate.mock.callCount(), 1);
	assert.equal(stores.chatStore.getChat(id)?.titleSource, "auto");
	assert.equal(stores.chatStore.getChat(id)?.title, "Phân loại bằng Bayes");
	assert.equal(hasRunningAutoTitle(), false);
});

test("restore stays busy during auto-title generation, even after a duplicate settlement", async () => {
	const id = await ordinary();
	const { promise: generating, resolve: started } = Promise.withResolvers<void>();
	const { promise: gate, resolve: finish } = Promise.withResolvers<void>();
	const pending = autoTitleSession(id, () => engine, async () => {
		started();
		await gate;
		throw new Error("Provider went offline");
	});
	await generating;
	try {
		assert.ok(hasRunningAutoTitle());
		const duplicate = async () => { duplicateCalls++; return "Tiêu đề trùng"; };
		let duplicateCalls = 0;
		await autoTitleSession(id, () => engine, duplicate);
		assert.equal(duplicateCalls, 0);
		assert.ok(hasRunningAutoTitle());
		await assert.rejects(backups.restore(Buffer.alloc(0)), { status: 409 });
	} finally {
		finish();
		await pending;
	}
	assert.equal(hasRunningAutoTitle(), false);
	await assert.rejects(backups.restore(Buffer.alloc(0)), /Tệp ZIP không phải bản sao lưu Elnope/);
});
