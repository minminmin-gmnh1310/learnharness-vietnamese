import { lazyStream } from "@earendil-works/pi-ai/api/lazy";
import type { AssistantMessage, AssistantMessageEvent, SimpleStreamOptions, StreamFunction } from "@earendil-works/pi-ai";
import type { PiEngine } from "../agent/models.ts";
import type { AgentRouteMetadata } from "../core/agent-routing.ts";
import { isOpenRouterFree, OPENROUTER_CATALOG_TTL, supportsOpenRouterRole } from "../core/openrouter-ranking.ts";
import { sameAgentModel, type AgentModelRef, type AgentRoutingSettings } from "../core/settings.ts";
import { currentOpenRouterCatalog, isOpenRouterFailoverStatus, noteOpenRouterFailure, openRouterFailureStatus } from "./openrouter-catalog.ts";

function stamp(event: AssistantMessageEvent, route: AgentRouteMetadata): AssistantMessageEvent {
	const mark = (message: AssistantMessage) => ({ ...message, agentRoute: route });
	if (event.type === "error") return { ...event, error: mark(event.error) };
	if (event.type === "done") return { ...event, message: mark(event.message) };
	return { ...event, partial: mark(event.partial) };
}

function hasOutput(event: AssistantMessageEvent): boolean {
	if (event.type === "error" || event.type === "done") return false;
	return event.partial.content.some((block) =>
		block.type === "toolCall" || (block.type === "text" ? Boolean(block.text) : Boolean(block.thinking || block.redacted)));
}

interface Candidate {
	ref: AgentModelRef;
	engine: PiEngine;
}

/** Keep provider-specific options and credentials on their original route. */
function optionsForBaseline(options: SimpleStreamOptions | undefined): SimpleStreamOptions {
	return { signal: options?.signal, identity: options?.identity, maxTokens: options?.maxTokens };
}

export function withOpenRouterFailover(
	route: AgentRouteMetadata,
	readSettings: () => AgentRoutingSettings | undefined,
	createEngine: (ref: AgentModelRef, fallback: boolean) => PiEngine,
	canUseFallback: (ref: AgentModelRef) => boolean,
): PiEngine {
	const primary = route.model;
	if (!isOpenRouterFree(primary)) return createEngine(primary, false);
	const eligible = (ref: AgentModelRef) => currentOpenRouterCatalog().models.some((model) =>
		model.id === ref.id && ref.id.endsWith(":free") && ref.provider === "openrouter" && supportsOpenRouterRole(model, route.role));
	const removed = () => {
		const catalog = currentOpenRouterCatalog();
		return primary.id !== "openrouter/free" && catalog.fetchedAt !== null &&
			Date.now() - catalog.fetchedAt < OPENROUTER_CATALOG_TTL && !catalog.models.some(({ id }) => id === primary.id);
	};
	const prepare = (ref: AgentModelRef): Candidate[] => {
		if (!canUseFallback(ref)) return [];
		try {
			const engine = createEngine(ref, true);
			return route.role === "vision" && !engine.model.input.includes("image") ? [] : [{ ref, engine }];
		} catch { return []; }
	};
	const backups = () => {
		const settings = readSettings();
		const free = (settings?.[route.role]?.fallbacks ?? []).filter((ref) => !sameAgentModel(ref, primary) && eligible(ref));
		const baseline = settings?.baseline;
		return {
			free,
			baseline: settings?.allowPaidBaselineFallback === true && baseline && !sameAgentModel(baseline, primary)
				&& !free.some((ref) => sameAgentModel(ref, baseline))
				&& (!isOpenRouterFree(baseline) || eligible(baseline)) ? baseline : undefined,
		};
	};
	let preferred: PiEngine;
	let primaryEngine: PiEngine | undefined;
	try {
		primaryEngine = createEngine(primary, false);
		preferred = primaryEngine;
	} catch (error) {
		if (!removed()) throw error;
		const { free, baseline } = backups();
		const fallback = [...free, ...(baseline ? [baseline] : [])].flatMap(prepare)[0];
		if (!fallback) throw error;
		preferred = fallback.engine;
	}

	const streamFn: StreamFunction = (requestModel, context, options) => {
		if (!sameAgentModel(requestModel, preferred.model)) {
			return lazyStream(preferred.model, async () => { throw new Error("The request model does not match the selected provider and model."); });
		}
		async function* events(): AsyncGenerator<AssistantMessageEvent> {
			const { free, baseline } = backups();
			const images = context.messages.some((message) => Array.isArray(message.content) &&
				message.content.some((block) => block.type === "image"));
			const freeEngines = free.flatMap(prepare).filter(({ engine }) => !images || engine.model.input.includes("image"));
			const paid = baseline ? prepare(baseline).filter(({ engine }) => !images || engine.model.input.includes("image")) : [];
			const missing = removed();
			const primaryStatus = openRouterFailureStatus(primary);
			let reason = missing ? 404 : primaryStatus;
			const original = primaryEngine ? [{ ref: primary, engine: primaryEngine }] : [];
			const freeCandidates = (missing ? freeEngines : [...original, ...freeEngines]).sort((a, b) =>
				Number(Boolean(openRouterFailureStatus(a.ref))) - Number(Boolean(openRouterFailureStatus(b.ref))));
			const candidates = [...freeCandidates, ...paid];
			let lastError: AssistantMessageEvent | undefined;
			for (const [index, { ref, engine }] of candidates.entries()) {
				if (options?.signal?.aborted) options.signal.throwIfAborted();
				const isPrimary = sameAgentModel(primary, ref);
				if (!isPrimary && !canUseFallback(ref)) continue;
				if (!isPrimary && baseline && sameAgentModel(ref, baseline)) {
					const current = readSettings();
					if (current?.allowPaidBaselineFallback !== true || !sameAgentModel(ref, current.baseline)) continue;
				} else if (!isPrimary && !eligible(ref)) continue;
				const fallback = !isPrimary && reason !== undefined
					? { ...route, model: ref, failover: { from: primary, status: reason },
						...(engine.model.reasoning && engine.level ? { reasoningEffort: engine.level } : {}) } : undefined;
				const scoped = ref.provider === primary.provider && (isPrimary || !sameAgentModel(ref, baseline))
					? options : optionsForBaseline(options);
				let status: number | undefined;
				let emitted = false;
				const buffered: AssistantMessageEvent[] = [];
				const stream = engine.streamFn(engine.model, context, {
					...scoped,
					...(isOpenRouterFree(ref) && index < candidates.length - 1 ? { maxRetries: 0 } : {}),
					onResponse: async (response, model) => {
						status = response.status;
						await scoped?.onResponse?.(response, model);
					},
				});
				for await (const event of stream) {
					const output = fallback ? stamp(event, fallback) : event;
					if (event.type === "error" && event.reason === "error" && isOpenRouterFree(ref) && isOpenRouterFailoverStatus(status)) {
						noteOpenRouterFailure(ref, status);
						if (!emitted && index < candidates.length - 1 && !options?.signal?.aborted) {
							if (isPrimary) reason = status;
							lastError = output;
							break;
						}
					}
					if (!emitted && !hasOutput(event) && event.type !== "done" && event.type !== "error" && buffered.length < 8) {
						buffered.push(output);
						continue;
					}
					if (!emitted) yield* buffered;
					emitted = true;
					yield output;
				}
				if (emitted) return;
			}
			if (lastError) yield lastError;
			else throw new Error("Mô hình đã chọn và các mô hình dự phòng hiện không khả dụng.");
		}
		return lazyStream(preferred.model, async () => events(), undefined, options?.signal);
	};
	return { ...preferred, streamFn };
}
