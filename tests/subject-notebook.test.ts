import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { syncBuiltinESMExports } from "node:module";
import { after, it } from "node:test";
import { createFauxCore, createProvider, fauxAssistantMessage } from "@earendil-works/pi-ai";
import { GENZSHOP_PROVIDER } from "../src/core/auth-keys.ts";
import { commentary } from "./fixtures/genzshop-commentary.ts";

const dir = fs.mkdtempDisposableSync(path.join(os.tmpdir(), "lh-subject-notebook-"));
process.env.LH_DATA_DIR = dir.path;
process.env.LH_AUTH_FILE = path.join(dir.path, "auth.json");
after(() => dir.remove());
const { stores } = await import("../src/server/stores.ts");
const { piModels } = await import("../src/agent/models.ts");
const { captureBackupData } = await import("../src/server/backup-data.ts");
const { GET, PUT } = await import("../app/api/subjects/[id]/notebook/route.ts");
const { POST } = await import("../app/api/subjects/[id]/notebook/compile/route.ts");
const { subjectRawNotebookMarkdown } = await import("../src/core/subject-notebook.ts");
const { hasRunningSubjectNotebookCompile } = await import("../src/server/subject-notebook.ts");
const { backups } = await import("../src/server/backup-runtime.ts");
const { invalidateFileCaches } = await import("../src/store/file-cache.ts");
const { buildSubjectMemory } = await import("../src/server/subject-memory.ts");
const { readSubjectNotebook } = await import("../src/server/subject-notebook.ts");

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
		const different = await POST(new Request("http://fixture/notebook/compile", { method: "POST",
			body: JSON.stringify({ force: true, model: { provider: "openrouter", id: "fixture/different:free" } }) }), params);
		assert.equal(different.status, 409);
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

it("shares compact notebook metadata with Subject memory and invalidates it on file changes and restore", (t) => {
	const id = "sub_note_cache";
	const now = new Date().toISOString();
	const subject = { id, name: "Giải tích", defaultStudyMode: "fast" as const, instructions: "", sources: [], createdAt: now, updatedAt: now };
	stores.subjectStore.save(subject);
	const session = stores.chatStore.createChat("Bài kiểm tra cache", undefined, undefined, id);
	const note = { ...fauxAssistantMessage(":::notebook Alpha\n- Ví dụ.\n:::"), id: "note" };
	stores.chatStore.saveMessages(session.id, [note]);
	const file = path.join(dir.path, "chats", session.id + ".json");
	const stamp = new Date("2026-01-01T00:00:00Z");
	const later = new Date("2026-01-01T00:00:02Z");
	fs.utimesSync(file, stamp, stamp);
	const read = fs.readFileSync;
	const original = read(file, "utf8");
	let reads = 0;
	const mocked = t.mock.method(fs, "readFileSync", (...args: unknown[]) => {
		if (args[0] === file) reads++;
		return Reflect.apply(read, fs, args);
	});
	syncBuiltinESMExports();
	try {
		invalidateFileCaches();
		const snapshot = readSubjectNotebook(id)!;
		assert.deepEqual(snapshot.rawEntries.map(entry => entry.title), ["Alpha"]);
		assert.match(buildSubjectMemory(stores, "elsewhere", subject), /Bài kiểm tra cache.*Alpha/);
		assert.equal(reads, 1);
		stores.chatStore.getChatNotebookNotes(session.id)[0]!.note.title = "Local mutation";
		assert.equal(stores.chatStore.getChatNotebookNotes(session.id)[0]?.note.title, "Alpha");
		fs.writeFileSync(file, original.replace("Alpha", "Bravo"));
		fs.utimesSync(file, later, later);
		assert.equal(stores.chatStore.getChatNotebookNotes(session.id)[0]?.note.title, "Bravo");
		assert.equal(reads, 2);
		fs.writeFileSync(file, original.replace("Alpha", "Charlie"));
		fs.utimesSync(file, later, later);
		assert.equal(readSubjectNotebook(id)?.rawEntries[0]?.title, "Charlie");
		assert.equal(reads, 3);
		fs.writeFileSync(file, original.replace("Alpha", "Foxtrot"));
		fs.utimesSync(file, later, later);
		assert.equal(stores.chatStore.getChatNotebookNotes(session.id)[0]?.note.title, "Charlie");
		invalidateFileCaches();
		assert.match(buildSubjectMemory(stores, "elsewhere", subject), /Foxtrot/);
		assert.equal(reads, 4);
	} finally {
		mocked.mock.restore();
		syncBuiltinESMExports();
	}
});

it("compiles through ChatGPT, GenZ Shop and OpenRouter with exact manual provider bindings", async (t) => {
	const id = "sub_models";
	const now = new Date().toISOString();
	stores.subjectStore.save({ id, name: "Mô hình", defaultStudyMode: "balanced", instructions: "", sources: [], createdAt: now, updatedAt: now });
	const session = stores.chatStore.createChat("Bài mẫu", undefined, undefined, id);
	stores.chatStore.saveMessages(session.id, [
		{ ...fauxAssistantMessage(":::notebook Ví dụ\n- Ghi chú mẫu.\n:::"), id: "note" },
	]);
	const genz = { provider: "genzshop", id: "genz-notebook-fixture" };
	const router = { provider: "openrouter", id: "owner/notebook-fixture:free" };
	const chatGPT = { provider: "chatgpt", id: "gpt-5" };
	stores.settingsStore.writeSettings({ version: 2, genzshop: { manualModels: [genz.id] }, studyModels: {
		balanced: { teaching: { provider: genz.provider, model: genz.id, reasoningEffort: "low" } },
	} });
	process.env.GENZSHOP_API_KEY = "genz-fixture";
	process.env.OPENROUTER_API_KEY = "openrouter-fixture";
	process.env.LH_DESKTOP_SERVER = "1";
	process.env.LH_DESKTOP_API_SECRET = "d".repeat(64);
	const background: boolean[] = [];
	const stamp = { epoch: 1, authorityRevision: 1, revision: 1, accountId: "notebook-fixture" };
	Object.defineProperty(process, "connected", { configurable: true, value: true });
	Object.defineProperty(process, "send", { configurable: true, value: (packet: { op: string; id: string; background?: boolean }, callback?: () => void) => {
		const isLease = packet.op === "lease";
		if (isLease) background.push(packet.background!);
		queueMicrotask(() => (process.emit as (event: string, value: unknown) => boolean)("message", {
			channel: "lh:chatgpt", id: packet.id, op: packet.op, ok: true,
			value: isLease ? { ...stamp, accessToken: "fixture-oauth" } : { ...stamp,
				status: { available: true, pending: false, allowBackgroundUse: false, activeId: stamp.accountId,
					accounts: [{ id: stamp.accountId, connected: true, planEnabled: true }], error: null },
				models: [{ id: chatGPT.id, name: "ChatGPT Fixture" }] },
		}));
		callback?.();
		return true;
	} });
	const output = "## Phần 1: Bản mẫu\n\nGhi chú mẫu.";
	const calls: string[] = [];
	t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
		const request = new Request(input, init);
		const body = await request.json() as { model: string; max_tokens?: number };
		const origin = new URL(request.url).origin;
		const events = (frames: { type: string }[], named = false) => new Response(frames.map(frame =>
			`${named ? `event: ${frame.type}\n` : ""}data: ${JSON.stringify(frame)}\n\n`).join(""), { headers: { "content-type": "text/event-stream" } });
		if (origin === GENZSHOP_PROVIDER.baseUrl) {
			calls.push(body.model);
			assert.equal(body.model, genz.id);
			const frames = [
				{ type: "message_start", message: { id: "msg_fixture", role: "assistant", type: "message", model: genz.id, content: [], usage: { input_tokens: 12, output_tokens: 0 } } },
				{ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
				{ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: output } },
				{ type: "content_block_stop", index: 0 },
				{ type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 12 } },
				{ type: "message_stop" },
			];
			return events(frames, true);
		}
		if (origin === "https://openrouter.ai") {
			calls.push(body.model);
			assert.equal(body.model, router.id);
			assert.ok(body.max_tokens && body.max_tokens <= 4096);
			const chunk = { id: "fixture", model: router.id, choices: [{ index: 0, delta: { content: output }, finish_reason: "stop" }] };
			return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, { headers: { "content-type": "text/event-stream" } });
		}
		assert.equal(origin, "https://api.openai.com");
		assert.equal(request.headers.get("authorization"), "Bearer fixture-oauth");
		calls.push(body.model);
		assert.equal(body.model, chatGPT.id);
		const item = { type: "message", id: "msg_fixture", role: "assistant", content: [], status: "in_progress" };
		const part = { type: "output_text", text: output, annotations: [] };
		const done = { ...item, content: [part], status: "completed" };
		const frames = [
			{ type: "response.created", response: { id: "resp_fixture" } },
			{ type: "response.output_item.added", output_index: 0, item },
			{ type: "response.content_part.added", output_index: 0, content_index: 0, part: { ...part, text: "" } },
			{ type: "response.output_text.delta", output_index: 0, content_index: 0, delta: output },
			{ type: "response.output_item.done", output_index: 0, item: done },
			{ type: "response.completed", response: { id: "resp_fixture", status: "completed", output: [done],
				usage: { input_tokens: 10, output_tokens: 4, total_tokens: 14 } } },
		];
		return events(frames);
	});
	const post = (body: object) => POST(new Request("http://fixture/notebook/compile", { method: "POST", body: JSON.stringify(body) }),
		{ params: Promise.resolve({ id }) });
	assert.equal((await post({ model: router.id })).status, 400);
	const autoChatGPT = await post({ model: chatGPT });
	assert.equal(autoChatGPT.status, 503);
	assert.match((await autoChatGPT.json()).error, /chưa cho phép biên soạn tự động/);
	for (const [payload, expected] of [[{}, genz], [{ force: true, model: router }, router], [{ force: true, model: chatGPT }, chatGPT]] as const) {
		const response = await post(payload);
		assert.equal(response.status, 200, await response.clone().text());
		const { compiled } = await response.json();
		assert.equal(compiled.modelLabel, `${expected.provider}/${expected.id}`);
		assert.equal(compiled.compiledMarkdown, output);
	}
	const params = { params: Promise.resolve({ id }) };
	const update = (model: object | null) => PUT(new Request("http://fixture/notebook", { method: "PUT",
		body: JSON.stringify({ model }) }), params);
	const read = async () => (await GET(new Request("http://fixture/notebook"), params)).json();
	assert.equal((await update(router)).status, 200);
	assert.deepEqual((await read()).compilerModel, router);
	const remembered = await post({ force: true });
	assert.equal(remembered.status, 200, await remembered.clone().text());
	assert.equal((await remembered.json()).compiled.modelLabel, `${router.provider}/${router.id}`);
	assert.equal((await update(null)).status, 200);
	assert.equal((await read()).compilerModel, undefined);
	assert.deepEqual(calls, [genz.id, router.id, chatGPT.id, router.id]);
	assert.deepEqual(background, [false]);
});
