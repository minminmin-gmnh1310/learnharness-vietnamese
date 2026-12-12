import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { normalizeContext, type AssistantMessage } from "@earendil-works/pi-ai";
import { Type } from "typebox";
import { GENZSHOP_PROVIDER } from "../src/core/auth-keys.ts";
import { applyStudyModel, CURRENT_SETTINGS_VERSION, STUDY_AGENT_ROLES, STUDY_MODES, type StudyModelSlot } from "../src/core/settings.ts";
import { resolveAgentRoute } from "../src/core/agent-routing.ts";
import { genzshopVisibleContent } from "../src/core/genzshop-output.ts";
import { collectSessionNotebookNotes, extractNotebookNotes } from "../src/core/notebook-notes.ts";
import { projectView } from "../src/core/view.ts";
import { commentary, internalPlanning, teachingProse } from "./fixtures/genzshop-commentary.ts";
import { readHistory, oldExcerpt, recentExcerpt } from "./fixtures/stale-read.ts";
import { toLlmMessages } from "../src/core/native-messages.ts";
import { DYNAMIC_GUIDANCE_BOUNDARY } from "../src/agent/prompt-prefix.ts";

const root = fs.mkdtempDisposableSync(path.join(os.tmpdir(), "lh-genzshop-"));
process.env.LH_DATA_DIR = path.join(root.path, "data");
const profile = path.join(root.path, "profile");
fs.mkdirSync(profile);
const authFile = path.join(profile, "auth.json");
fs.writeFileSync(authFile, "{}");
process.env.LH_AUTH_FILE = authFile;
delete process.env.GENZSHOP_API_KEY;
after(() => root.remove());

const { GET: keys } = await import("../app/api/keys/route.ts");
const { PUT: saveKey } = await import("../app/api/keys/[id]/route.ts");
const { PUT: saveSettings } = await import("../app/api/settings/[section]/route.ts");
const { GET: getSettings } = await import("../app/api/settings/route.ts");
const { catalogSlots, modelCatalog } = await import("../src/server/model-catalog.ts");
const { readSettings, writeSettings } = await import("../src/store/settings.ts");
const { piEngineForSpec } = await import("../src/agent/models.ts");

const key = "sk-genzshop-synthetic-fixture-1234567890";
const { id: provider, models } = GENZSHOP_PROVIDER;

test("the standard Providers key API unlocks both native IDs and persists extra IDs under GenZ Shop", async () => {
	const body = await (await keys()).json();
	assert.deepEqual(body.providers.find(({ id }: { id: string }) => id === provider),
		{ id: provider, envVar: "GENZSHOP_API_KEY", label: "GenZ Shop (DeepSeek)" });
	assert.equal(modelCatalog().models.some((model) => model.provider === provider), false);
	const saved = await saveKey(new Request("http://localhost/api/keys/GENZSHOP_API_KEY", {
		method: "PUT", body: JSON.stringify({ value: key }),
	}), { params: Promise.resolve({ id: "GENZSHOP_API_KEY" }) });
	assert.equal(saved.status, 200);
	assert.ok(!(await saved.text()).includes(key));
	assert.equal(JSON.parse(fs.readFileSync(authFile, "utf8")).GENZSHOP_API_KEY, key);
	assert.deepEqual(modelCatalog().models.filter((model) => model.provider === provider).map(({ id }) => id).sort(), [...models].sort());
	const exact = "tenant/deepseek-r1:revision-2";
	const studyModels = applyStudyModel({ provider, id: exact });
	const changed = await saveSettings(new Request("http://localhost/api/settings/studyModels", {
		method: "PUT", body: JSON.stringify(studyModels),
	}), { params: Promise.resolve({ section: "studyModels" }) });
	assert.equal(changed.status, 200, await changed.clone().text());
	assert.deepEqual(readSettings()?.studyModels, studyModels);
	assert.deepEqual(catalogSlots().cheap?.model, { provider, id: exact });
	assert.ok(modelCatalog().models.some((model) => model.provider === provider && model.id === exact));
	assert.ok(!JSON.stringify(readSettings()).includes(key));
});

test("version 2 Agent writes round-trip all modes, roles and efforts without legacy models replacing them", async () => {
	const previous = readSettings();
	assert.ok(previous);
	const legacy = { strong: { model: { provider: "anthropic", id: "legacy-only" } } };
	const studyModels = applyStudyModel({ provider: "chatgpt", id: "subscription-fixture" });
	writeSettings({ ...previous, version: CURRENT_SETTINGS_VERSION, models: legacy, studyModels });
	const efforts = ["minimal", "low", "medium", "high", "xhigh", "off"] as const satisfies readonly StudyModelSlot["reasoningEffort"][];
	try {
		for (const [i, mode] of STUDY_MODES.entries()) {
			for (const [j, role] of STUDY_AGENT_ROLES.entries()) {
				studyModels[mode]![role] = { provider, model: models[j % models.length]!, reasoningEffort: efforts[(i * 4 + j) % efforts.length]! };
				const response = await saveSettings(new Request("http://localhost/api/settings/studyModels", {
					method: "PUT", body: JSON.stringify(studyModels),
				}), { params: Promise.resolve({ section: "studyModels" }) });
				assert.equal(response.status, 200, await response.clone().text());
				const { settings } = await response.json();
				assert.equal(settings.version, CURRENT_SETTINGS_VERSION);
				assert.deepEqual(settings.studyModels, studyModels);
				assert.deepEqual(readSettings()?.studyModels, studyModels);
				const fetched = await (await getSettings()).json();
				assert.deepEqual(fetched.settings.studyModels, studyModels);
				assert.deepEqual(fetched.settings.models.strong.model, legacy.strong.model);
			}
		}
	} finally { writeSettings(previous); }
});

const callee = { type: "toolCall", id: "toolu_fixture", name: "record_answer", arguments: { result: "ok" } } as const;
const publicText = { type: "text", text: commentary.thinking } as const;

function events(model: string, blocks: AssistantMessage["content"], stopReason = "tool_use") {
	const chunks: Array<{ type: string; [field: string]: unknown }> = [];
	for (const [index, block] of blocks.entries()) {
		const start = block.type === "toolCall" ? { type: "tool_use", id: block.id, name: block.name, input: {} }
			: block.type === "thinking" ? { type: "thinking", thinking: "", signature: "" } : { type: "text", text: "" };
		chunks.push({ type: "content_block_start", index, content_block: start });
		if (block.type === "thinking") {
			for (const thinking of [block.thinking.slice(0, 16), block.thinking.slice(16)]) {
				chunks.push({ type: "content_block_delta", index, delta: { type: "thinking_delta", thinking } });
			}
			if (block.thinkingSignature) chunks.push({ type: "content_block_delta", index, delta: { type: "signature_delta", signature: block.thinkingSignature } });
		} else if (block.type === "text") {
			chunks.push({ type: "content_block_delta", index, delta: { type: "text_delta", text: block.text } });
		} else {
			for (const partial_json of ['{"result":', '"ok"}']) chunks.push({ type: "content_block_delta", index, delta: { type: "input_json_delta", partial_json } });
		}
		chunks.push({ type: "content_block_stop", index });
	}
	const payloads = [
		{ type: "message_start", message: { id: "msg_fixture", role: "assistant", type: "message", model, content: [], usage: { input_tokens: 12, output_tokens: 0 } } },
		...chunks,
		{ type: "message_delta", delta: { stop_reason: stopReason }, usage: { output_tokens: 10 } },
		{ type: "message_stop" },
	];
	return new Response(payloads.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(""), {
		headers: { "Content-Type": "text/event-stream" },
	});
}

test("GenZ Shop caches the static system block and preserves paired reads", async () => {
	process.env.GENZSHOP_API_KEY = key;
	const engine = piEngineForSpec({ provider, id: models[0]! }, false);
	const history = readHistory();
	const system: Array<Array<{ text: string; cache_control?: { type: string } }>> = [];
	for (const memory of ["old memory", "updated memory"]) {
		const result = await engine.streamFn(engine.model, normalizeContext({
			systemPrompt: "Static instructions" + DYNAMIC_GUIDANCE_BOUNDARY + memory, messages: toLlmMessages(history),
		}), {
			sessionId: "same-session", cacheRetention: "short",
			fetch: async (_url, init) => {
				const body = JSON.parse(String(init?.body));
				system.push(body.system);
				const blocks = body.messages.flatMap((message: any) => message.content);
				assert.ok(blocks.some((block: any) => block.type === "tool_use" && block.id === "toolu_old"));
				const old = blocks.find((block: any) => block.type === "tool_result" && block.tool_use_id === "toolu_old");
				assert.ok(old);
				assert.match(JSON.stringify(old), /12-21/);
				assert.ok(!JSON.stringify(old).includes(oldExcerpt));
				assert.ok(JSON.stringify(blocks.find((block: any) => block.tool_use_id === "toolu_recent")).includes(recentExcerpt));
				return events(engine.model.id, [publicText], "end_turn");
			},
		}).result();
		assert.equal(result.stopReason, "stop", result.errorMessage);
	}
	assert.equal(system.length, 2);
	const [first, second] = system;
	assert.ok(first?.[0] && first[1] && second?.[0] && second[1]);
	assert.deepEqual(first[0], second[0]);
	assert.equal(first[0].cache_control?.type, "ephemeral");
	assert.notEqual(first[1].text, second[1].text);
	assert.ok(JSON.stringify(history).includes(oldExcerpt));
});

test("GenZ Shop streams Anthropic tool calls and thinking over HTTPS with exact IDs and bounded study budgets", async () => {
	process.env.GENZSHOP_API_KEY = key;
	const context = normalizeContext({
		messages: [{ role: "user", content: "Offline test", timestamp: 1 }],
		tools: [{ name: "record_answer", description: "Save the test result.", parameters: Type.Object({ result: Type.String() }) }],
	});
	for (const id of models) {
		const settings = { studyModels: applyStudyModel({ provider, id }) };
		for (const [index, studyMode] of STUDY_MODES.entries()) {
			const route = resolveAgentRoute({ role: "teaching", studyMode, settings })!;
			const engine = piEngineForSpec({ ...route.model, thinkingLevel: route.thinkingLevel }, false, undefined, undefined, { studyMode });
			let calls = 0;
			const result = await engine.streamFn(engine.model, context, {
				maxTokens: 900_000,
				fetch: async (url, options) => {
					calls++;
					const request = new Request(url, options);
					assert.equal(request.url, "https://1gw.gwai.cloud/v1/messages");
					assert.equal(request.headers.get("x-api-key"), key);
					assert.equal(request.headers.get("authorization"), `Bearer ${key}`);
					assert.equal(request.redirect, "error");
					const body = await request.json();
					assert.equal(body.model, id);
					assert.equal(body.stream, true);
					assert.equal(body.max_tokens, [4096, 8192, 16384][index]);
					assert.deepEqual(body.output_config, { effort: ["low", "medium", "high"][index] });
					assert.deepEqual(body.thinking, { type: "adaptive" });
					assert.equal(body.tools[0].name, "record_answer");
					return events(id, [internalPlanning, publicText, callee]);
				},
			}).result();
			assert.equal(calls, 1, result.errorMessage);
			assert.equal(result.stopReason, "toolUse", result.errorMessage);
			assert.deepEqual(result.content, [internalPlanning, publicText, callee]);
		}
	}
});

test("proper thinking and text deltas keep distinct block indices through streamed tool arguments", async () => {
	const engine = piEngineForSpec({ provider, id: models[0] });
	const context = normalizeContext({ messages: [{ role: "user", content: "Offline test", timestamp: 1 }] });
	const source = engine.streamFn(engine.model, context, { fetch: async () => events(engine.model.id, [internalPlanning, publicText, callee]) });
	const indices = [];
	for await (const event of source) {
		if (event.type === "thinking_delta" || event.type === "text_delta" || event.type === "toolcall_end") {
			indices.push([event.type, event.contentIndex, event.partial.content[event.contentIndex]?.type]);
		}
	}
	assert.deepEqual(indices, [
		["thinking_delta", 0, "thinking"], ["thinking_delta", 0, "thinking"], ["text_delta", 1, "text"], ["toolcall_end", 2, "toolCall"],
	]);
	assert.deepEqual((await source.result()).content, [internalPlanning, publicText, callee]);
});

test("GenZ Shop recovers commentary before tool use, even on both sides of genuine planning", async () => {
	const engine = piEngineForSpec({ provider, id: models[0] });
	const context = normalizeContext({ messages: [{ role: "user", content: "Offline test", timestamp: 1 }] });
	const another = { ...commentary, thinking: "Ta chuyển sang kiểm tra kết quả." };
	const result = await engine.streamFn(engine.model, context, { fetch: async () => events(engine.model.id, [commentary, internalPlanning, another, callee]) }).result();
	assert.equal(result.stopReason, "toolUse", result.errorMessage);
	assert.deepEqual(result.content, [publicText, internalPlanning, { type: "text", text: another.thinking }, callee]);
	const record = [{ ...result, id: "tool-and-commentary" }];
	const parts = projectView(record).flatMap((message) => message.parts);
	assert.deepEqual(parts.filter((part) => part.type === "reasoning").map((part) => part.text), [internalPlanning.thinking]);
	assert.deepEqual(parts.filter((part) => part.type === "text").map((part) => part.text), [publicText.text, another.thinking]);
	assert.deepEqual(result.content[3], callee);
	assert.equal(parts.find((part) => part.toolCallId === callee.id)?.type, "tool-record_answer");
	assert.deepEqual(collectSessionNotebookNotes(record), extractNotebookNotes(publicText.text).notes);
});

test("a sole commentary block becomes a normal final reply with a notebook note", async () => {
	const engine = piEngineForSpec({ provider, id: models[0] });
	const context = normalizeContext({ messages: [{ role: "user", content: "Offline test", timestamp: 1 }] });
	const result = await engine.streamFn(engine.model, context, { fetch: async () => events(engine.model.id, [commentary], "end_turn") }).result();
	assert.equal(result.stopReason, "stop", result.errorMessage);
	assert.deepEqual(result.content, [publicText]);
	const notes = collectSessionNotebookNotes([{ ...result, id: "sole-commentary" }]);
	assert.deepEqual(notes.map(({ title }) => title), ["Giải phương trình"]);
	assert.match(extractNotebookNotes(publicText.text).bodyMarkdown, /Đúng rồi/);
	assert.ok(extractNotebookNotes(publicText.text).bodyMarkdown.includes(teachingProse));
});

test("normalization preserves genuine and redacted thinking, completed text, interrupted turns and other providers", () => {
	const raw = { provider, api: "anthropic-messages", stopReason: "toolUse" } as const;
	const actualReasoning = { ...internalPlanning, thinking: commentary.thinking };
	const redacted = { ...commentary, redacted: true } as const;
	for (const message of [
		{ ...raw, content: [actualReasoning] },
		{ ...raw, content: [redacted] },
		{ ...raw, content: [{ type: "thinking", thinking: commentary.thinking } as const] },
		{ ...raw, content: [commentary, publicText] },
		{ ...raw, content: [commentary], stopReason: "aborted" as const },
		{ ...raw, content: [commentary], stopReason: "error" as const },
		{ ...raw, content: [commentary], provider: "anthropic" },
		{ ...raw, content: [commentary], provider: "openrouter" },
		{ ...raw, content: [commentary], provider: "chatgpt" },
	]) assert.equal(genzshopVisibleContent(message), message.content);
});
