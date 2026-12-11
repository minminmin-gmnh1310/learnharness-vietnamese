import fs from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { PATHS } from "../../config.ts";
import { readBoundedJson } from "./custom-provider-body.ts";
import { writeFileAtomicSync } from "../store/atomic-write.ts";
import { setDiscoveredOpenRouterModels } from "../agent/models.ts";
import { OPENROUTER_CATALOG_TTL, OPENROUTER_COOLDOWN, type OpenRouterFreeCatalog, type OpenRouterFreeModel } from "../core/openrouter-ranking.ts";
import type { AgentModelRef } from "../core/settings.ts";

const MAX_BYTES = 8 * 1024 * 1024;
const FILE = path.join(/* turbopackIgnore: true */ PATHS.data, "openrouter-free-models.json");
const CHECK_INTERVAL = 15 * 60 * 1000;
const modelId = z.string().max(256).regex(/^[\w.-]+\/[\w.:-]+$/);
const capacity = z.number().int().positive().max(100_000_000);
const modelSchema = z.object({
	id: modelId, name: z.string().min(1).max(256), created: z.number().int().min(0).max(4_102_444_800),
	contextLength: capacity, maxCompletionTokens: capacity.optional(),
	supportsTools: z.boolean(), supportsReasoning: z.boolean(), supportsVision: z.boolean(),
	reasoningMandatory: z.boolean().optional(),
});
const savedSchema = z.object({ fetchedAt: z.number().int().positive(), models: z.array(modelSchema).max(3000) });
type Snapshot = z.infer<typeof savedSchema>;
const feedSchema = z.object({ data: z.array(z.unknown()).max(3000) });
const feedRow = z.object({
	id: modelId, name: z.string().min(1).max(256), created: z.number().int().min(0).max(4_102_444_800),
	context_length: capacity,
	pricing: z.object({ prompt: z.union([z.literal("0"), z.literal(0)]), completion: z.union([z.literal("0"), z.literal(0)]) }),
	supported_parameters: z.array(z.string()).optional(),
	reasoning: z.object({ mandatory: z.boolean().optional() }).nullish(),
	architecture: z.object({ input_modalities: z.array(z.string()).optional() }).optional(),
	top_provider: z.object({ max_completion_tokens: z.unknown().optional() }).nullish(),
});

export function parseOpenRouterFreeModels(body: unknown): OpenRouterFreeModel[] {
	const { data } = feedSchema.parse(body);
	const models = new Map<string, OpenRouterFreeModel>();
	for (const raw of data) {
		const parsed = feedRow.safeParse(raw);
		if (!parsed.success || parsed.data.id === "openrouter/free") continue;
		const row = parsed.data;
		const maxCompletionTokens = capacity.safeParse(row.top_provider?.max_completion_tokens);
		models.set(row.id, {
			id: row.id, name: row.name, created: row.created, contextLength: row.context_length,
			...(maxCompletionTokens.success ? { maxCompletionTokens: maxCompletionTokens.data } : {}),
			supportsTools: row.supported_parameters?.includes("tools") ?? false,
			supportsReasoning: row.reasoning != null || (row.supported_parameters?.some((name) => name === "reasoning" || name === "include_reasoning") ?? false),
			...(row.reasoning?.mandatory === true ? { reasoningMandatory: true } : {}),
			supportsVision: row.architecture?.input_modalities?.includes("image") ?? false,
		});
	}
	return [...models.values()];
}

interface State {
	snapshot?: Snapshot;
	restored?: Promise<void>;
	refreshing?: Promise<OpenRouterFreeCatalog>;
	timer?: ReturnType<typeof setInterval>;
	failures: Map<string, { until: number; status: number }>;
}
const KEY = Symbol.for("lh.openrouter-free-catalog");
const globals = globalThis as typeof globalThis & { [KEY]?: State };
const state = (): State => globals[KEY] ??= { failures: new Map() };

export function isOpenRouterFailoverStatus(status: number | undefined): status is 404 | 429 | 502 | 503 | 504 {
	return status === 404 || status === 429 || status === 502 || status === 503 || status === 504;
}

export function noteOpenRouterFailure(ref: AgentModelRef, status: number, now = Date.now()): void {
	if (ref.provider === "openrouter" && isOpenRouterFailoverStatus(status)) {
		state().failures.set(ref.id, { until: now + OPENROUTER_COOLDOWN, status });
	}
}

export function openRouterFailureStatus(ref: AgentModelRef, now = Date.now()): number | undefined {
	if (ref.provider !== "openrouter") return undefined;
	const failure = state().failures.get(ref.id);
	if (failure && failure.until > now) return failure.status;
	if (failure) state().failures.delete(ref.id);
}

export function currentOpenRouterCatalog(): OpenRouterFreeCatalog {
	const { snapshot, failures } = state();
	return {
		fetchedAt: snapshot?.fetchedAt ?? null,
		models: snapshot?.models ?? [],
		coolingDown: [...failures.keys()].filter((id) => openRouterFailureStatus({ provider: "openrouter", id }) !== undefined),
	};
}

function publish(snapshot: Snapshot): void {
	state().snapshot = snapshot;
	setDiscoveredOpenRouterModels(snapshot.models);
}

export function restoreOpenRouterCatalog(): Promise<void> {
	return state().restored ??= (async () => {
		try {
			if ((await fs.stat(FILE)).size > MAX_BYTES) return;
			publish(savedSchema.parse(JSON.parse(await fs.readFile(FILE, "utf-8"))));
		} catch { /* A missing or unreadable cache leaves the bundled models available. */ }
	})();
}

export function refreshOpenRouterCatalog(): Promise<OpenRouterFreeCatalog> {
	const current = state();
	return current.refreshing ??= (async () => {
		await restoreOpenRouterCatalog();
		try {
			const response = await fetch("https://openrouter.ai/api/v1/models", {
				credentials: "omit", redirect: "error", cache: "no-store", signal: AbortSignal.timeout(10_000),
			});
			if (!response.ok) {
				await response.body?.cancel();
				throw new Error("OpenRouter catalog request failed");
			}
			const snapshot = { fetchedAt: Date.now(), models: parseOpenRouterFreeModels(await readBoundedJson(response, MAX_BYTES)) };
			await fs.mkdir(PATHS.data, { recursive: true });
			writeFileAtomicSync(FILE, JSON.stringify(snapshot));
			publish(snapshot);
			return currentOpenRouterCatalog();
		} catch {
			return { ...currentOpenRouterCatalog(), refreshFailed: true };
		}
	})().finally(() => { current.refreshing = undefined; });
}

export function initializeOpenRouterCatalog(): void {
	if (process.env.NODE_ENV === "test" || state().timer) return;
	const check = async () => {
		await restoreOpenRouterCatalog();
		if (Date.now() - (state().snapshot?.fetchedAt ?? 0) >= OPENROUTER_CATALOG_TTL) await refreshOpenRouterCatalog();
	};
	void check();
	state().timer = setInterval(() => { void check(); }, CHECK_INTERVAL);
	state().timer?.unref();
}
