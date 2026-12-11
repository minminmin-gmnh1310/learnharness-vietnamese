import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test, type TestContext } from "node:test";
import { normalizeContext, type AssistantMessageEvent } from "@earendil-works/pi-ai";
import { lazyStream } from "@earendil-works/pi-ai/api/lazy";
import { AUTH_PROVIDER_ENV_VARS } from "../src/core/auth-keys.ts";
import type { LhMessage } from "../src/core/native-messages.ts";
import { OPENROUTER_COOLDOWN, rankOpenRouterModels, recommendAgentRoutes } from "../src/core/openrouter-ranking.ts";
import { AGENT_ROUTING_ROLES, type AgentRoutingSettings } from "../src/core/settings.ts";

const scratch = fs.mkdtempDisposableSync(path.join(os.tmpdir(), "lh-free-discovery-"));
process.env.LH_DATA_DIR = scratch.path;
process.env.LH_AUTH_FILE = path.join(scratch.path, "auth.json");
for (const key of AUTH_PROVIDER_ENV_VARS) delete process.env[key];
process.env.OPENROUTER_API_KEY = "fixture-openrouter-key";
process.env.DEEPSEEK_API_KEY = "fixture-deepseek-key";
fs.writeFileSync(process.env.LH_AUTH_FILE, "{}");
after(() => scratch.remove());

const { GET } = await import("../app/api/openrouter/free-models/route.ts");
const { POST } = await import("../app/api/openrouter/free-models/refresh/route.ts");
const { PUT } = await import("../app/api/settings/[section]/route.ts");
const { readSettings, writeSettings } = await import("../src/store/settings.ts");
const { currentOpenRouterCatalog, parseOpenRouterFreeModels, noteOpenRouterFailure, openRouterFailureStatus } = await import("../src/server/openrouter-catalog.ts");
const { withOpenRouterFailover } = await import("../src/server/openrouter-failover.ts");
const { piEngineForSpec, piModels, setModelCatalogOverlay } = await import("../src/agent/models.ts");
const { handleChatInput } = await import("../src/server/chat-handler.ts");
const { chatStore } = await import("../src/store/chats.ts");
const { runningTurn } = await import("../src/server/turn-runs.ts");

const row = (id: string, other: object = {}) => ({
	id, name: id, created: 1_780_000_000, context_length: 160_000,
	pricing: { prompt: "0", completion: 0 },
	supported_parameters: ["tools", "reasoning"],
	architecture: { input_modalities: ["text"] },
	top_provider: { max_completion_tokens: 2048 }, ...other,
});
const heavy = row("fixture/reasoner:free");
const image = row("fixture/vision:free", { architecture: { input_modalities: ["text", "image"] }, supported_parameters: ["tools", "include_reasoning"] });
const light = row("fixture/lightning:free", { supported_parameters: ["tools"], context_length: 32_000 });
const noTools = row("fixture/no-tools:free", { supported_parameters: [], context_length: 800_000 });
const primary = { provider: "openrouter", id: heavy.id };
const backup = { provider: "openrouter", id: image.id };
const baseline = { provider: "deepseek", id: "deepseek-flash" };
const context = normalizeContext({ messages: [{ role: "user", content: "Fixture", timestamp: 1 }] });

test("catalog endpoints restore cached data, refresh publicly and retain the snapshot offline", async (t) => {
	const now = Date.now();
	const models = parseOpenRouterFreeModels({ data: [light] });
	const cache = path.join(scratch.path, "openrouter-free-models.json");
	fs.writeFileSync(cache, JSON.stringify({ fetchedAt: now - 90_000_000, models }));
	assert.deepEqual(await (await GET()).json(), { fetchedAt: now - 90_000_000, models, coolingDown: [] });
	const calls = t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
		const request = new Request(input, init);
		assert.equal(request.url, "https://openrouter.ai/api/v1/models");
		assert.equal(request.headers.has("authorization"), false);
		return Response.json({ data: [heavy, image, light, noTools, row("openrouter/free"),
			row("fixture/paid:free", { pricing: { prompt: "0", completion: "0.001" } }),
			row("fixture/incomplete-price", { pricing: { prompt: 0 } })] });
	});
	const [first, second] = await Promise.all([POST(), POST()]);
	assert.equal(first.status, 200);
	assert.equal(second.status, 200);
	assert.equal(calls.mock.callCount(), 1);
	const refreshed = await first.json();
	assert.deepEqual(refreshed.models.map(({ id }: { id: string }) => id), [heavy.id, image.id, light.id, noTools.id]);
	assert.deepEqual(refreshed.models[1], {
		id: image.id, name: image.id, created: image.created, contextLength: 160_000, maxCompletionTokens: 2048,
		supportsTools: true, supportsReasoning: true, supportsVision: true,
	});
	calls.mock.mockImplementation(async () => { throw new Error("Offline"); });
	assert.deepEqual(await (await POST()).json(), { ...refreshed, refreshFailed: true });
	assert.deepEqual(JSON.parse(fs.readFileSync(cache, "utf8")), { fetchedAt: refreshed.fetchedAt, models: refreshed.models });
});

test("ranking honors role capabilities and the cooldown expires at 15 minutes", () => {
	const catalog = currentOpenRouterCatalog();
	for (const role of ["teacher", "verifier", "extractor"] as const) {
		assert.ok(rankOpenRouterModels(catalog.models, role).every(({ supportsTools }) => supportsTools));
	}
	assert.equal(rankOpenRouterModels(catalog.models, "vision")[0]?.id, image.id);
	assert.equal(rankOpenRouterModels(catalog.models, "background")[0]?.id, light.id);
	noteOpenRouterFailure(backup, 429, 100);
	assert.equal(openRouterFailureStatus({ ...backup, provider: "custom" }, 101), undefined);
	assert.equal(openRouterFailureStatus(backup, 100 + OPENROUTER_COOLDOWN - 1), 429);
	assert.equal(rankOpenRouterModels(catalog.models, "teacher", new Set([image.id]))[0]?.id, heavy.id);
	assert.equal(openRouterFailureStatus(backup, 100 + OPENROUTER_COOLDOWN), undefined);
});

test("recommendations keep exact provider pairs and rank free backups per role", () => {
	const catalog = currentOpenRouterCatalog();
	for (const provider of ["claude-code", "custom"]) {
		const baseline = { provider, id: heavy.id };
		const current = { baseline, verifier: { reasoningEffort: "high" as const } };
		const first = recommendAgentRoutes(catalog, current, "free_first");
		for (const role of AGENT_ROUTING_ROLES) {
			assert.equal(first[role]?.model?.provider, "openrouter");
			assert.ok(first[role]?.fallbacks?.every(({ provider, id }) => provider === "openrouter" && id.endsWith(":free")));
		}
		const hybrid = recommendAgentRoutes(catalog, current, "hybrid_baseline");
		assert.deepEqual(hybrid.verifier?.model, baseline);
		assert.deepEqual(hybrid.teacher?.model, primary);
		assert.deepEqual(hybrid.vision?.model, backup);
		const limited = recommendAgentRoutes({ ...catalog, models: catalog.models.filter(({ id }) => id === light.id) }, current, "hybrid_baseline");
		assert.deepEqual(limited.teacher?.model, baseline);
	}
});

test("recommendations publish the role reasoning defaults for reasoning-capable choices", () => {
	const catalog = currentOpenRouterCatalog();
	const reasoningCatalog = { ...catalog, models: catalog.models.map((model) => ({ ...model, supportsReasoning: true })) };
	const baseline = { provider: "claude-code", id: "mapped/deepseek:v3" };
	const current = { baseline, teacher: { reasoningEffort: "high" as const } };
	const first = recommendAgentRoutes(reasoningCatalog, current, "free_first");
	assert.deepEqual(AGENT_ROUTING_ROLES.map((role) => first[role]?.reasoningEffort), ["auto", "high", "high", "low", "low"]);
	const hybrid = recommendAgentRoutes(reasoningCatalog, current, "hybrid_baseline", true);
	assert.deepEqual(hybrid.verifier, { model: baseline, reasoningEffort: "high", fallbacks: undefined });
});

test("Settings accepts exact baseline and ordered backups and rejects invalid consent or oversized lists", async () => {
	const save = (body: unknown) => PUT(new Request("http://localhost/api/settings/agentRouting", { method: "PUT", body: JSON.stringify(body) }),
		{ params: Promise.resolve({ section: "agentRouting" }) });
	const routing = { baseline, strategy: "hybrid_baseline", allowPaidBaselineFallback: false,
		teacher: { model: primary, fallbacks: [backup, { provider: "openrouter", id: light.id }] } };
	assert.equal((await save(routing)).status, 200);
	assert.deepEqual(readSettings()?.agentRouting, routing);
	assert.equal((await save({ ...routing, allowPaidBaselineFallback: "true" })).status, 400);
	assert.equal((await save({ teacher: { fallbacks: [...routing.teacher.fallbacks, baseline] } })).status, 400);
});

function mockCompletions(t: TestContext, respond: (body: { model: string; max_tokens: number }) => Response) {
	const seen: { model: string; max_tokens: number; auth: string | null; reasoning?: { effort: string; max_tokens?: number } }[] = [];
	t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
		const request = new Request(input, init);
		const body = await request.json();
		seen.push({ ...body, auth: request.headers.get("authorization") });
		return respond(body);
	});
	return seen;
}
function answer() {
	return new Response('data: {"id":"fixture","choices":[{"index":0,"delta":{"content":"OK"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
		{ headers: { "content-type": "text/event-stream" } });
}
const refuse = (status: number) => Response.json({ error: { code: status, message: "Fixture upstream error" } }, { status });

test("discovery upgrades stale catalog reasoning and sends exact effort without changing the free ID or budget", async (t) => {
	const discovered = piModels().getModel(primary.provider, primary.id)!;
	setModelCatalogOverlay(new Map([[primary.provider, [{ ...discovered, reasoning: false, thinkingLevelMap: { low: null, medium: null, high: null } }]]]));
	t.after(() => setModelCatalogOverlay(new Map()));
	const seen = mockCompletions(t, () => answer());
	for (const level of ["low", "medium", "high"] as const) {
		const engine = piEngineForSpec({ ...primary, thinkingLevel: level }, false);
		assert.equal(engine.level, level);
		const response = await engine.streamFn(engine.model, context, {
			onPayload: (payload) => ({ ...(payload as object), reasoning: { max_tokens: 32_000 } }),
		}).result();
		assert.equal(response.stopReason, "stop");
		const sent = seen.pop();
		assert.equal(sent?.model, primary.id);
		assert.equal(sent?.max_tokens, 2048);
		assert.deepEqual(sent?.reasoning, { effort: level });
	}
});
const reset = () => {
	for (const ref of [primary, backup]) {
		noteOpenRouterFailure(ref, 404, 1);
		openRouterFailureStatus(ref);
	}
};
function engine(settings: AgentRoutingSettings) {
	return withOpenRouterFailover({ role: "teacher", model: primary }, () => settings,
		(ref) => piEngineForSpec(ref, false), () => true);
}

for (const status of [404, 429, 503]) {
	test(`HTTP ${status} retries an exact free backup and clamps both payloads`, async (t) => {
		reset();
		const seen = mockCompletions(t, ({ model }) => model === primary.id ? refuse(status) : answer());
		const routed = engine({ teacher: { fallbacks: [backup] } });
		const message = await routed.streamFn(routed.model, context).result() as LhMessage;
		assert.deepEqual(seen.map(({ model, max_tokens }) => [model, max_tokens]), [[heavy.id, 2048], [image.id, 2048]]);
		assert.equal(message.role, "assistant");
		assert.deepEqual(message.agentRoute, { role: "teacher", model: backup, reasoningEffort: "medium", failover: { from: primary, status } });
	});
}

test("paid backups are ignored and only explicit consent permits the exact Baseline with its own key", async (t) => {
	let allow = false;
	const seen = mockCompletions(t, ({ model }) => model === baseline.id ? answer() : refuse(404));
	const settings = { teacher: { fallbacks: [baseline] }, baseline, get allowPaidBaselineFallback() { return allow; } };
	reset();
	const routed = engine(settings);
	assert.equal((await routed.streamFn(routed.model, context).result()).stopReason, "error");
	assert.deepEqual(seen.map(({ model }) => model), [primary.id]);
	allow = true;
	assert.equal((await routed.streamFn(routed.model, context, { apiKey: "fixture-openrouter-key" }).result()).stopReason, "stop");
	assert.deepEqual(seen.map(({ model, auth }) => [model, auth]), [
		[primary.id, "Bearer fixture-openrouter-key"], [primary.id, "Bearer fixture-openrouter-key"],
		[baseline.id, "Bearer fixture-deepseek-key"],
	]);
});

test("a failed request that emitted text is never replayed on a backup", async () => {
	reset();
	const dispatched: string[] = [];
	const routed = withOpenRouterFailover({ role: "teacher", model: primary }, () => ({ teacher: { fallbacks: [backup] } }),
		(ref) => {
			const { model } = piEngineForSpec(ref);
			return { model, streamFn: (_request, _context, options) => {
				async function* events(): AsyncGenerator<AssistantMessageEvent> {
					dispatched.push(ref.id);
					await options?.onResponse?.({ status: 503, headers: {} }, model);
					const partial = {
						role: "assistant" as const, api: model.api, provider: model.provider, model: model.id,
						content: [{ type: "text" as const, text: "Already streamed" }],
						usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
						stopReason: "error" as const, timestamp: Date.now(),
					};
					yield { type: "start", partial };
					yield { type: "error", reason: "error", error: partial };
				}
				return lazyStream(model, async () => events());
			} };
		}, () => true);
	assert.equal((await routed.streamFn(routed.model, context).result()).stopReason, "error");
	assert.deepEqual(dispatched, [primary.id]);
});

test("a real chat turn persists the fallback notice and reports the actual provider/model", async (t) => {
	reset();
	writeSettings({ version: 1, graph: { enabled: false }, agentRouting: { teacher: { model: primary, fallbacks: [backup] } } });
	const chat = chatStore.createChat("Failover fixture");
	const seen = mockCompletions(t, ({ model }) => model === primary.id ? refuse(429) : answer());
	const response = await handleChatInput(chat.id, { type: "text", text: "Teach a concept." });
	assert.equal(response.status, 200, response.status === 200 ? undefined : await response.clone().text());
	assert.deepEqual(await response.json(), { ok: true });
	const turn = runningTurn(chat.id);
	if (turn) assert.match(await new Response(turn.subscribe()).text(), /"failover"/);
	assert.deepEqual(seen.map(({ model }) => model), [primary.id, backup.id]);
	assert.deepEqual(seen.at(-1)?.reasoning, { effort: "medium" });
	assert.equal(chatStore.getChat(chat.id)?.messages.findLast(({ role }) => role === "assistant")?.agentRoute?.reasoningEffort, "medium");
	assert.deepEqual(chatStore.getChat(chat.id)?.messages.findLast(({ role }) => role === "assistant")?.agentRoute?.failover,
		{ from: primary, status: 429 });
});

test("refresh-confirmed removal starts directly on the eligible backup", async (t) => {
	reset();
	const fetcher = t.mock.method(globalThis, "fetch", async () => Response.json({ data: [image] }));
	assert.equal((await POST()).status, 200);
	fetcher.mock.restore();
	const seen = mockCompletions(t, () => answer());
	const routed = engine({ teacher: { fallbacks: [backup] } });
	const message = await routed.streamFn(routed.model, context).result() as LhMessage;
	assert.deepEqual(seen.map(({ model }) => model), [backup.id]);
	assert.deepEqual(message.agentRoute?.failover, { from: primary, status: 404 });
});
