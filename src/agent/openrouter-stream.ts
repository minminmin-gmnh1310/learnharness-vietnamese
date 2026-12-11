import { lazyStream } from "@earendil-works/pi-ai/api/lazy";
import type { Api, Model, SimpleStreamOptions, StreamFunction } from "@earendil-works/pi-ai";
import { DEFAULT_STUDY_MODE, OPENROUTER_MAX_OUTPUT_TOKENS, type StudyMode } from "../core/settings.ts";
import { openRouterRequestError } from "../core/openrouter-errors.ts";
import type { OpenRouterFreeModel } from "../core/openrouter-ranking.ts";
import { capturePreparedBackgroundPayload } from "./background-capture.ts";

const BACKGROUND_MAX_OUTPUT_TOKENS = 4096;
const defaults: Record<StudyMode, number> = { fast: 4096, balanced: 8192, deep: 16_384 };

export interface OpenRouterOutputSettings {
	studyMode?: StudyMode;
	readMaxOutputTokens?: () => number | undefined;
}

function tokenLimit(value: unknown): number {
	return typeof value === "number" && Number.isFinite(value) && value >= 1 ? Math.floor(value) : Infinity;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function streamOpenRouter(
	stream: StreamFunction,
	model: Model<Api>,
	context: Parameters<StreamFunction>[1],
	options: SimpleStreamOptions,
	background: boolean,
	settings?: OpenRouterOutputSettings,
	discovered?: OpenRouterFreeModel,
) {
	const override = tokenLimit(settings?.readMaxOutputTokens?.());
	const automatic = background ? BACKGROUND_MAX_OUTPUT_TOKENS : defaults[settings?.studyMode ?? DEFAULT_STUDY_MODE];
	const limit = Math.min(
		background ? BACKGROUND_MAX_OUTPUT_TOKENS : OPENROUTER_MAX_OUTPUT_TOKENS,
		override === Infinity ? automatic : override,
		tokenLimit(model.maxTokens),
		tokenLimit(discovered?.maxCompletionTokens),
		tokenLimit(options.maxTokens),
	);
	const free = model.id.endsWith(":free") || model.id === "openrouter/free";
	// Let Pi build the native request with a bounded budget, then enforce it on
	// the final body. Adapters can lower it to fit the context or raise it for
	// reasoning. Only a lower value is allowed through.
	const wireModel = model.api === "openai-completions"
		? { ...model, compat: { ...model.compat, maxTokensField: "max_tokens" as const } }
		: model;
	let status: number | undefined;
	const source = stream(wireModel, context, {
		...options,
		maxTokens: limit,
		onPayload: async (payload, target) => {
			if (!isRecord(payload)) throw new Error("Invalid OpenRouter request payload");
			const nativeLimit = Math.min(limit, tokenLimit(payload.max_tokens), tokenLimit(payload.max_completion_tokens));
			const replacement = await options.onPayload?.(payload, target);
			const changed = replacement === undefined ? payload : replacement;
			if (!isRecord(changed)) throw new Error("Invalid OpenRouter request payload");
			const maxTokens = Math.min(nativeLimit, tokenLimit(changed.max_tokens), tokenLimit(changed.max_completion_tokens));
			const prepared: Record<string, unknown> = { ...changed, model: model.id, max_tokens: maxTokens };
			delete prepared.max_completion_tokens;
			if (free) {
				delete prepared.models;
				delete prepared.fallbacks;
				delete prepared.route;
			}
			const effort = options.reasoning;
			if (discovered?.supportsReasoning && (effort === "low" || effort === "medium" || effort === "high")) {
				const reasoning = isRecord(prepared.reasoning) ? prepared.reasoning : {};
				const { max_tokens: _budget, enabled: _enabled, ...reasoningOptions } = reasoning;
				prepared.reasoning = { ...reasoningOptions, effort };
				delete prepared.reasoning_effort;
			}
			// Legacy Anthropic thinking needs at least 1024 tokens and shares max_tokens.
			const thinking = prepared.thinking;
			if (model.api === "anthropic-messages" && isRecord(thinking) && thinking.type === "enabled" && typeof thinking.budget_tokens === "number") {
				if (maxTokens <= 1024) delete prepared.thinking;
				else prepared.thinking = { ...thinking, budget_tokens: Math.min(thinking.budget_tokens, maxTokens - 1) };
			}
			capturePreparedBackgroundPayload(prepared, target);
			return prepared;
		},
		onResponse: async (response, target) => {
			status = response.status;
			await options.onResponse?.(response, target);
		},
	});
	async function* functionEvents() {
		for await (const event of source) {
			const friendly = event.type === "error" && event.reason === "error" ? openRouterRequestError(status) : undefined;
			if (event.type === "error" && friendly) yield { ...event, error: { ...event.error, errorMessage: friendly.message } };
			else yield event;
		}
	}
	return lazyStream(model, async () => functionEvents(), undefined, options.signal);
}
