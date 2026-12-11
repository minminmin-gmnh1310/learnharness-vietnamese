import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, mock, test, type TestContext } from "node:test";
import { fauxAssistantMessage, fauxToolCall, normalizeContext, type SimpleStreamOptions } from "@earendil-works/pi-ai";
import { AUTH_PROVIDER_ENV_VARS } from "../src/core/auth-keys.ts";
import { applyStudyModel, type StudyMode } from "../src/core/settings.ts";
import { toLlmMessages } from "../src/core/native-messages.ts";
import { projectView } from "../src/core/view.ts";

const scratch = fs.mkdtempDisposableSync(path.join(os.tmpdir(), "lh-openrouter-budget-"));
process.env.LH_DATA_DIR = scratch.path;
process.env.LH_AUTH_FILE = path.join(scratch.path, "auth.json");
for (const key of AUTH_PROVIDER_ENV_VARS) delete process.env[key];
process.env.OPENROUTER_API_KEY = "synthetic-router-key";
fs.writeFileSync(process.env.LH_AUTH_FILE, "{}");
after(() => scratch.remove());

const { piEngineForSpec, piModels } = await import("../src/agent/models.ts");
const { refreshModelCatalog } = await import("../src/server/remote-model-catalog.ts");
const { modelCatalog } = await import("../src/server/model-catalog.ts");
const { chatStore } = await import("../src/store/chats.ts");
const { readSettings, writeSettings } = await import("../src/store/settings.ts");
const { stores } = await import("../src/server/stores.ts");
const { extraction, handleChatInput } = await import("../src/server/chat-handler.ts");
const { runningTurn } = await import("../src/server/turn-runs.ts");
const { PUT } = await import("../app/api/settings/[section]/route.ts");
const { POST: scanMistakes } = await import("../app/api/mistakes/scan/route.ts");
const { PUT: saveChatSettings } = await import("../app/api/chats/[id]/settings/route.ts");

const id = "meta/muse-ember-1.1:free";
const model = { provider: "openrouter", id };
const context = normalizeContext({ messages: [{ role: "user", content: "Offline fixture", timestamp: 1 }] });
const modes: Array<[StudyMode, number]> = [["fast", 4096], ["balanced", 8192], ["deep", 16384]];
const row = {
	...model, name: "Muse Ember 1.1 (free)", api: "openai-completions", baseUrl: "https://openrouter.ai/api/v1",
	reasoning: true, input: ["text"], contextWindow: 1_048_576, maxTokens: 524_288,
	thinkingLevelMap: { off: "none", low: "low", medium: "medium", high: "high" },
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, compat: { thinkingFormat: "openrouter" },
};
const routedIds = { teaching: id, probing: "fixture/prober:free", practice: "fixture/practice:free", background: "fixture/background:free" };
const routing = applyStudyModel(model);
for (const [studyMode] of modes) {
	for (const [role, model] of Object.entries(routedIds) as [keyof typeof routedIds, string][]) {
		routing[studyMode]![role]!.model = model;
	}
}

before(async () => {
	const catalogFetch = mock.method(globalThis, "fetch", async (input: URL) => {
		assert.equal(input.href, "https://pi.dev/api/models/providers/openrouter?types=chat");
		return Response.json([row, { ...row, id: "fixture/short-output:free", maxTokens: 3072 },
			...Object.entries(routedIds).filter(([role]) => role !== "teaching").map(([role, id]) => ({ ...row, id, input: role === "practice" ? ["text", "image"] : ["text"] }))]);
	});
	try { assert.equal(await refreshModelCatalog(), "updated"); }
	finally { catalogFetch.mock.restore(); }
	assert.ok(modelCatalog().models.some(entry => entry.provider === model.provider && entry.id === id));
	writeSettings({ version: 1, graph: { enabled: false }, models: { strong: { model }, cheap: { model } } });
});

type Payload = Record<string, unknown> & { tools?: Array<{ function: { name: string } }> };
function mockOpenRouter(t: TestContext, respond: (body: Payload) => Response) {
	const calls: Payload[] = [];
	t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
		const request = new Request(input, init);
		assert.equal(new URL(request.url).origin, "https://openrouter.ai");
		assert.equal(request.headers.get("authorization"), "Bearer synthetic-router-key");
		const body = await request.json() as Payload;
		calls.push(body);
		return respond(body);
	});
	return calls;
}

function sse(delta: object, reason = "stop") {
	const chunk = { id: "test-request", model: id, choices: [{ index: 0, delta, finish_reason: reason }] };
	return new Response("data: " + JSON.stringify(chunk) + "\n\ndata: [DONE]\n\n", {
		headers: { "content-type": "text/event-stream" },
	});
}

function submitted(name: string, args: object) {
	return sse({ tool_calls: [{ index: 0, id: "call_fixture", type: "function", function: { name, arguments: JSON.stringify(args) } }] }, "tool_calls");
}

function refused(status: number) {
	return Response.json({ error: { code: status, message: "Raw upstream fixture" } }, { status });
}

function assertBudget(body: Payload | undefined, tokens: number, wireId = id) {
	assert.ok(body, "no provider request made");
	assert.equal(body.model, wireId);
	assert.equal(body.max_tokens, tokens);
	for (const key of ["max_completion_tokens", "models", "route", "fallbacks"]) assert.equal(Object.hasOwn(body, key), false, key);
}

test("provider payload preserves exact ID, study-mode defaults, settings override and smaller limits", async (t) => {
	const calls = mockOpenRouter(t, () => sse({ content: "OK" }));
	for (const [studyMode, budget] of modes) {
		const engine = piEngineForSpec(model, false, undefined, undefined, { studyMode });
		assert.equal(engine.model.contextWindow, row.contextWindow);
		assert.equal(engine.model.maxTokens, row.maxTokens);
		assert.equal((await engine.streamFn(engine.model, context).result()).stopReason, "stop");
		assertBudget(calls.pop(), budget);
	}
	let override = 2048;
	const engine = piEngineForSpec(model, false, undefined, undefined, { studyMode: "deep", readMaxOutputTokens: () => override });
	await engine.streamFn(engine.model, context).result();
	assertBudget(calls.pop(), 2048);
	override = row.contextWindow;
	await engine.streamFn(engine.model, context).result();
	assertBudget(calls.pop(), 16_384);
	await engine.streamFn(engine.model, context, { maxTokens: 512 }).result();
	assertBudget(calls.pop(), 512);
	const limited = piEngineForSpec({ ...model, id: "fixture/short-output:free" }, false);
	await limited.streamFn(limited.model, context).result();
	assertBudget(calls.pop(), 3072, limited.model.id);
});

const saveGeneral = (body: object) => PUT(new Request("http://localhost/api/settings/general", {
	method: "PUT", body: JSON.stringify(body),
}), { params: Promise.resolve({ section: "general" }) });
const saveRouting = (body: object) => PUT(new Request("http://localhost/api/settings/studyModels", {
	method: "PUT", body: JSON.stringify(body),
}), { params: Promise.resolve({ section: "studyModels" }) });

function mistakeSession() {
	const chat = chatStore.createChat("Ôn đạo hàm");
	chatStore.saveMessages(chat.id, [{
		role: "toolResult", id: "wrong-answer", toolCallId: "call_quiz", toolName: "quiz", timestamp: 1, isError: false, content: [],
		details: { kind: "quiz", questionText: "Đạo hàm của x bình phương?", correct: false,
			answers: [{ index: 1, label: "x" }], options: [{ index: 1, label: "x" }, { index: 2, label: "2x" }], correctIndices: [2] },
	}]);
	return chat;
}

test("General Settings persists a bounded override and clearing restores auto", async () => {
	assert.equal((await saveGeneral({ studyMode: "deep", maxOutputTokens: 2560 })).status, 200);
	assert.deepEqual(readSettings()?.general, { studyMode: "deep", maxOutputTokens: 2560 });
	for (const value of [0, 1.5, "4096", null, row.contextWindow]) {
		assert.equal((await saveGeneral({ maxOutputTokens: value })).status, 400);
		assert.equal(readSettings()?.general?.maxOutputTokens, 2560);
	}
	assert.equal((await saveGeneral({ studyMode: "deep" })).status, 200);
	assert.deepEqual(readSettings()?.general, { studyMode: "deep" });
});

test("teaching and practice send their session budgets, then pick up the global override", async (t) => {
	let reply = () => sse({ content: "Bắt đầu." });
	const calls = mockOpenRouter(t, () => reply());
	const teacherTrace = fauxAssistantMessage([fauxToolCall("probe_done", {}, { id: "call_probe" })], { stopReason: "toolUse" });
	async function turn(studyMode: StudyMode, kind?: "practice") {
		const chat = chatStore.createChat("Bài học", kind, { model, studyMode });
		if (!kind) chatStore.saveMessages(chat.id, [
			{ ...teacherTrace, id: "probe_call" },
			{ id: "probe_result", role: "toolResult", toolCallId: "call_probe", toolName: "probe_done", content: [{ type: "text", text: "ready" }], details: { ok: true }, isError: false, timestamp: 1 },
		]);
		const response = await handleChatInput(chat.id, { type: "text", text: "Học đạo hàm." });
		assert.equal(response.status, 200, await response.clone().text());
		assert.deepEqual(await response.json(), { ok: true });
		const active = runningTurn(chat.id);
		if (active) await new Response(active.subscribe()).text();
		return JSON.stringify(chatStore.getChat(chat.id)?.messages);
	}
	for (const [studyMode, budget] of modes) {
		assert.match(await turn(studyMode), /Bắt đầu/);
		assertBudget(calls.pop(), budget);
		assert.match(await turn(studyMode, "practice"), /Bắt đầu/);
		assertBudget(calls.pop(), budget);
	}
	assert.equal((await saveGeneral({ maxOutputTokens: 6200 })).status, 200);
	assert.match(await turn("fast", "practice"), /Bắt đầu/);
	assertBudget(calls.pop(), 6200);
	reply = () => refused(402);
	assert.match(await turn("fast"), /OpenRouter \(402\).*Cài đặt/);
	assertBudget(calls.pop(), 6200);
	assert.equal(calls.length, 0);
});

test("Subject Graph extraction and auditing use the background cap, and Mistakes uses a smaller override", async (t) => {
	assert.equal((await saveGeneral({ maxOutputTokens: 16_384 })).status, 200);
	const calls = mockOpenRouter(t, (body) => {
		const tools = body.tools?.map(tool => tool.function.name) ?? [];
		if (tools.includes("submit_findings")) return submitted("submit_findings", {
			propositions: [{ id: "p1", name: "Đạo hàm", statement: "Đạo hàm của x bình phương là 2x.", aliases: [] }], chains: [],
		});
		if (tools.includes("submit_review")) return submitted("submit_review", { links: [] });
		assert.ok(tools.includes("submit_mistakes"));
		return refused(429);
	});
	const subject = { id: "subject_fixture", name: "Toán", instructions: "", defaultStudyMode: "deep" as const,
		createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z", sources: [] };
	stores.subjectStore.save(subject);
	const stats = await extraction.importNotes({ subjectId: subject.id, filePath: path.join(scratch.path, "fixture.md"), text: "Đạo hàm của x bình phương là 2x." });
	assert.deepEqual(stats, { nodes: 1, chains: 0 });
	assert.equal(calls.length, 2, "extractor and auditor each dispatched once");
	for (const body of calls.splice(0)) assertBudget(body, 4096);
	assert.equal((await saveGeneral({ maxOutputTokens: 2200 })).status, 200);
	const chat = mistakeSession();
	const response = await scanMistakes(new Request("http://localhost/api/mistakes/scan", {
		method: "POST", body: JSON.stringify({ sessionId: chat.id }),
	}));
	assert.equal(response.status, 429, await response.clone().text());
	assert.match((await response.json()).error, /chọn một mô hình :free khác/);
	assert.equal(calls.length, 1);
	assertBudget(calls[0], 2200);
});

test("OpenRouter 402 and 429 produce Vietnamese guidance and never send paid fallback IDs", async (t) => {
	let status = 402;
	const calls = mockOpenRouter(t, () => refused(status));
	const engine = piEngineForSpec(model, false);
	const options: SimpleStreamOptions = {
		maxRetries: 0,
		onPayload: payload => ({ ...payload as Payload, model: "meta/muse-ember-1.1", max_tokens: row.contextWindow,
			models: ["meta/muse-ember-1.1"], fallbacks: [{ model: "meta/muse-ember-1.1" }], route: "fallback" }),
	};
	for (const [code, help] of [[402, /tín dụng.*giảm số token đầu ra tối đa.*Cài đặt/], [429, /giới hạn lượt dùng.*thử lại.*:free khác/]] as const) {
		status = code;
		const message = await engine.streamFn(engine.model, context, options).result();
		assert.equal(message.stopReason, "error");
		assert.match(message.errorMessage ?? "", help);
		assert.doesNotMatch(message.errorMessage ?? "", /Raw upstream/);
	}
	assert.equal(calls.length, 2);
	for (const body of calls) assertBudget(body, 8192);
});

test("direct DeepSeek, Gemini, OpenAI and Anthropic retain their native output options", async (t) => {
	t.mock.method(globalThis, "fetch", async () => { throw new Error("Unexpected network call"); });
	for (const [provider, modelId, key] of [
		["deepseek", "deepseek-flash", "DEEPSEEK_API_KEY"], ["google", "gemini-2.5-flash", "GEMINI_API_KEY"],
		["openai", "gpt-4o-mini", "OPENAI_API_KEY"], ["anthropic", "claude-sonnet-4-6", "ANTHROPIC_API_KEY"],
	] as const) {
		process.env[key] = "synthetic-provider-key";
		const engine = piEngineForSpec({ provider, id: modelId, thinkingLevel: "off" }, false, undefined, undefined, { readMaxOutputTokens: () => 1024 });
		async function captured(native: boolean) {
			let payload: unknown;
			const stream = native ? piModels().streamSimple.bind(piModels()) : engine.streamFn;
			const result = await stream(engine.model, context, {
				maxTokens: 6000, reasoning: engine.level === "off" ? undefined : engine.level,
				onPayload: value => { payload = value; throw new Error("Fixture captured"); },
			}).result();
			assert.ok(payload, result.errorMessage);
			return payload;
		}
		assert.deepEqual(await captured(false), await captured(true), provider);
		delete process.env[key];
	}
});

test("the engine refuses a same-ID model from a different provider before dispatch", async (t) => {
	const requests = t.mock.method(globalThis, "fetch", async () => { throw new Error("Unexpected dispatch"); });
	const engine = piEngineForSpec({ provider: "deepseek", id: "deepseek-flash" });
	for (const provider of ["claude-code", "custom", "openrouter"]) {
		const result = await engine.streamFn({ ...engine.model, provider }, context).result();
		assert.equal(result.stopReason, "error");
		assert.match(result.errorMessage ?? "", /does not match the selected provider and model/);
	}
	assert.equal(requests.mock.callCount(), 0);
});

test("routed Settings round trip to real lesson, Practice, and image requests and retain bounded output", async (t) => {
	assert.equal((await saveRouting({ fast: { practice: { model: id, reasoningEffort: "high" } } })).status, 400);
	assert.equal((await saveRouting({ fast: { practice: { provider: "openrouter", model: id, reasoningEffort: "extreme" } } })).status, 400);
	const saved = await saveRouting(routing);
	assert.equal(saved.status, 200, await saved.clone().text());
	assert.deepEqual((await saved.json()).settings.studyModels, routing);
	assert.deepEqual(readSettings()?.studyModels, routing);
	assert.equal((await saveGeneral({ studyMode: "deep" })).status, 200);

	let responding = id;
	const calls = mockOpenRouter(t, (body) => {
		assert.equal(body.model, responding);
		return sse({ content: "Xong." });
	});
	const chat = chatStore.createChat("Đạo hàm", undefined, { studyMode: "fast", thinkingLevel: "auto" });
	const practice = chatStore.createChat("Bài luyện", "practice", { studyMode: "deep", thinkingLevel: "off" });
	const setSession = async (studyMode: StudyMode, thinkingLevel: "auto" | "low") => {
		const response = await saveChatSettings(new Request("http://localhost/api/chats/fixture/settings", {
			method: "PUT", body: JSON.stringify({ studyMode, thinkingLevel }),
		}), { params: Promise.resolve({ id: chat.id }) });
		assert.equal(response.status, 200);
		assert.equal((await response.json()).settings.thinkingLevel, thinkingLevel);
	};
	const image = { type: "image" as const, mimeType: "image/png", data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR4nGMAAQAABQABDQottAAAAABJRU5ErkJggg==" };
	async function turn(chatId: string, role: keyof typeof routedIds, tokens: number, reasoning: string, withImage = false) {
		responding = routedIds[role];
		const response = await handleChatInput(chatId, { type: "text", text: "Tiếp tục.", ...(withImage ? { images: [image] } : {}) });
		assert.equal(response.status, 200, await response.clone().text());
		const active = runningTurn(chatId);
		if (active) await new Response(active.subscribe()).text();
		const request = calls.shift();
		assertBudget(request, tokens, responding);
		assert.deepEqual(request?.reasoning, { effort: reasoning });
		if (withImage) assert.match(JSON.stringify(request?.messages), /image_url/);
		const messages = chatStore.getChat(chatId)!.messages;
		const latest = messages.findLast(({ role }) => role === "assistant");
		assert.deepEqual(latest?.agentRoute, {
			role, model: { provider: "openrouter", id: responding }, reasoningEffort: reasoning === "none" ? "off" : reasoning,
		});
		assert.deepEqual(projectView(messages).flatMap(({ parts }) => parts).find(({ sourceMessageId, type }) => sourceMessageId === latest?.id && type === "step-start")?.agentRoute, latest?.agentRoute);
		assert.ok(!JSON.stringify(toLlmMessages(messages)).includes("agentRoute"));
	}
	await turn(chat.id, "probing", 4096, "low");
	await setSession("balanced", "auto");
	await turn(chat.id, "probing", 8192, "medium");
	await setSession("deep", "auto");
	await turn(chat.id, "probing", 16_384, "medium");
	await setSession("deep", "low");
	await turn(chat.id, "probing", 16_384, "low");
	await turn(practice.id, "practice", 16_384, "none");
	await turn(practice.id, "practice", 16_384, "none", true);
	assert.match(JSON.stringify(chatStore.getChat(practice.id)?.messages), /image/);
	assert.equal(calls.length, 0);
});

test("Graph audit and Mistakes share the configured background model and cap", async (t) => {
	assert.equal((await saveRouting(routing)).status, 200);
	assert.equal((await saveGeneral({ studyMode: "deep" })).status, 200);
	const calls = mockOpenRouter(t, (body) => {
		const tools = body.tools?.map(tool => tool.function.name) ?? [];
		if (tools.includes("submit_findings")) return submitted("submit_findings", {
			propositions: [{ id: "p1", name: "Vectors", statement: "A zero vector has zero magnitude.", aliases: [] }], chains: [],
		});
		if (tools.includes("submit_review")) return submitted("submit_review", { links: [] });
		assert.ok(tools.includes("submit_mistakes"));
		return refused(429);
	});
	const stats = await extraction.importNotes({ filePath: path.join(scratch.path, "vectors.md"), text: "A zero vector has zero magnitude." });
	assert.deepEqual(stats, { nodes: 1, chains: 0 });
	assert.equal(calls.length, 2);
	for (const body of calls.splice(0)) {
		assertBudget(body, 4096, routedIds.background);
		assert.deepEqual(body.reasoning, { effort: "low" });
	}
	const chat = mistakeSession();
	const response = await scanMistakes(new Request("http://localhost/api/mistakes/scan", { method: "POST", body: JSON.stringify({ sessionId: chat.id }) }));
	assert.equal(response.status, 429);
	assert.equal(calls.length, 1);
	assertBudget(calls[0], 4096, routedIds.background);
});
