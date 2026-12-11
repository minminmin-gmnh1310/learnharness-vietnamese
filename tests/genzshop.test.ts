import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { normalizeContext } from "@earendil-works/pi-ai";
import { Type } from "typebox";
import { GENZSHOP_PROVIDER } from "../src/core/auth-keys.ts";
import { applyStudyModel, STUDY_MODES } from "../src/core/settings.ts";
import { resolveAgentRoute } from "../src/core/agent-routing.ts";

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
const { catalogSlots, modelCatalog } = await import("../src/server/model-catalog.ts");
const { readSettings } = await import("../src/store/settings.ts");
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

function events(model: string) {
	const payloads = [
		{ type: "message_start", message: { id: "msg_fixture", role: "assistant", type: "message", model, content: [], usage: { input_tokens: 12, output_tokens: 0 } } },
		{ type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "", signature: "" } },
		{ type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "checking" } },
		{ type: "content_block_stop", index: 0 },
		{ type: "content_block_start", index: 1, content_block: { type: "tool_use", id: "toolu_fixture", name: "record_answer", input: {} } },
		{ type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: '{"result":"ok"}' } },
		{ type: "content_block_stop", index: 1 },
		{ type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { output_tokens: 10 } },
		{ type: "message_stop" },
	];
	return new Response(payloads.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(""), {
		headers: { "Content-Type": "text/event-stream" },
	});
}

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
					return events(id);
				},
			}).result();
			assert.equal(calls, 1, result.errorMessage);
			assert.equal(result.stopReason, "toolUse", result.errorMessage);
			assert.ok(result.content.some((part) => part.type === "thinking" && part.thinking === "checking"));
			assert.ok(result.content.some((part) => part.type === "toolCall" && part.arguments.result === "ok"));
		}
	}
});
