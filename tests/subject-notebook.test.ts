import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, it } from "node:test";
import { createFauxCore, createProvider, fauxAssistantMessage } from "@earendil-works/pi-ai";
import { commentary } from "./fixtures/genzshop-commentary.ts";

const dir = fs.mkdtempDisposableSync(path.join(os.tmpdir(), "lh-subject-notebook-"));
process.env.LH_DATA_DIR = dir.path;
process.env.LH_AUTH_FILE = path.join(dir.path, "auth.json");
after(() => dir.remove());
const { stores } = await import("../src/server/stores.ts");
const { piModels } = await import("../src/agent/models.ts");
const { captureBackupData } = await import("../src/server/backup-data.ts");
const { GET } = await import("../app/api/subjects/[id]/notebook/route.ts");
const { POST } = await import("../app/api/subjects/[id]/notebook/compile/route.ts");
const { subjectRawNotebookMarkdown } = await import("../src/core/subject-notebook.ts");
const { hasRunningSubjectNotebookCompile } = await import("../src/server/subject-notebook.ts");
const { backups } = await import("../src/server/backup-runtime.ts");

it("aggregates active sessions, recovers GenZ notes and recompiles atomically on changed fingerprints", async () => {
	const now = new Date().toISOString();
	const id = "sub_notebook_fixture";
	const subject = { id, name: "Xác suất", defaultStudyMode: "deep" as const, instructions: "", sources: [], createdAt: now, updatedAt: now };
	stores.subjectStore.save(subject);
	stores.subjectStore.save({ ...subject, id: "other_subject" });
	const { chatStore } = stores;
	const first = chatStore.createChat("Bài 1", undefined, undefined, id);
	const second = chatStore.createChat("Bài 2", undefined, undefined, id);
	const outside = chatStore.createChat("Bài ngoài môn", undefined, undefined, "other_subject");
	const removed = chatStore.createChat("Bài đã xóa", undefined, undefined, id);
	const msg = (name: string, timestamp: number) => ({ ...fauxAssistantMessage(`:::notebook ${name}\n- Giữ $x^2$.\n:::`), id: name, timestamp });
	const initial = msg("Công thức", 1);
	chatStore.saveMessages(first.id, [initial]);
	chatStore.saveMessages(second.id, [{ ...fauxAssistantMessage(""), id: "recovered", timestamp: 2,
		provider: "genzshop", api: "anthropic-messages", content: [commentary] }]);
	chatStore.saveMessages(outside.id, [msg("Không thuộc môn", 3)]);
	chatStore.saveMessages(removed.id, [msg("Không hiện khi đã xóa", 4)]);
	assert.ok(chatStore.trashChat(removed.id));
	const params = { params: Promise.resolve({ id }) };
	const get = async () => (await GET(new Request("http://fixture/notebook"), params)).json();
	const post = (force = false) => POST(new Request("http://fixture/notebook/compile", { method: "POST", body: JSON.stringify({ force }) }), params);
	const original = await get();
	assert.deepEqual(original.rawEntries.map((entry: { title: string }) => entry.title), ["Công thức", "Giải phương trình"]);
	assert.equal((await get()).sourceFingerprint, original.sourceFingerprint);
	assert.match(subjectRawNotebookMarkdown(subject.name, original.rawEntries), /Bài 1[\s\S]*\$x\^2\$[\s\S]*Bài 2/);
	assert.ok(chatStore.restoreTrashedChat(removed.id, () => true));
	assert.notEqual((await get()).sourceFingerprint, original.sourceFingerprint);
	assert.ok(chatStore.trashChat(removed.id));
	assert.equal((await get()).sourceFingerprint, original.sourceFingerprint);
	assert.equal((await post()).status, 503);

	const core = createFauxCore({});
	const model = { ...core.getModel(), provider: "subject-notebook-fixture", id: "background-deep" };
	let calls = 0;
	let release!: () => void;
	let entered!: () => void;
	const gate = new Promise<void>(resolve => { release = resolve; });
	const started = new Promise<void>(resolve => { entered = resolve; });
	core.setResponses([async context => {
		calls++;
		entered();
		assert.match(JSON.stringify(context.messages), /Công thức[\s\S]*Giải phương trình/);
		await gate;
		return fauxAssistantMessage("## Phần 1: Công thức\n\nDùng $x^2$.");
	}, () => { calls++; throw new Error("Mock gateway failure"); }]);
	piModels().setProvider(createProvider({ id: model.provider, models: [model],
		api: { stream: core.streamSimple, streamSimple: core.streamSimple },
		auth: { apiKey: { name: "fixture", resolve: async () => ({ auth: {} }) } } }));
	stores.settingsStore.writeSettings({ version: 2, studyModels: { deep: {
		background: { provider: model.provider, model: model.id, reasoningEffort: "low" },
		teaching: { provider: "chatgpt", model: "gpt-6.2-sol", reasoningEffort: "high" },
	} } });
	const compiling = post();
	await started;
	const duplicate = post(true);
	try {
		assert.equal((await get()).savedCompiled, null);
		assert.equal(hasRunningSubjectNotebookCompile(), true);
		await assert.rejects(backups.restore(Buffer.alloc(0)), { status: 409 });
	} finally {
		release();
	}
	const firstResponse = await compiling;
	assert.equal(firstResponse.status, 200);
	const compiled = (await firstResponse.json()).compiled;
	const secondResponse = await duplicate;
	assert.equal(secondResponse.status, 200);
	assert.deepEqual((await secondResponse.json()).compiled, compiled);
	assert.equal(hasRunningSubjectNotebookCompile(), false);
	await assert.rejects(backups.restore(Buffer.alloc(0)), /Tệp ZIP không phải bản sao lưu Elnope/);
	assert.equal(calls, 1);
	assert.equal(compiled.sourceEntryCount, 2);
	assert.equal(compiled.modelLabel, `${model.provider}/${model.id}`);
	assert.deepEqual((await get()).savedCompiled, compiled);
	assert.equal((await post()).status, 200);
	assert.equal(calls, 1);
	assert.match((await captureBackupData(dir.path)).get("subjects.json")!.toString(), /compiledMarkdown/);
	assert.deepEqual(chatStore.getChat(first.id)!.messages, [initial]);
	chatStore.saveMessages(first.id, [initial, msg("Ghi chú mới", 6)]);
	assert.notEqual((await get()).sourceFingerprint, compiled.sourceFingerprint);
	assert.equal((await post()).status, 502);
	assert.equal(hasRunningSubjectNotebookCompile(), false);
	assert.equal(calls, 2);
	assert.deepEqual((await get()).savedCompiled, compiled);
});
