import { createProvider, type Model, type SimpleStreamOptions, type StreamFunction } from "@earendil-works/pi-ai";
import { lazyStream } from "@earendil-works/pi-ai/api/lazy";
import { anthropicMessagesApi } from "@earendil-works/pi-ai/api/anthropic-messages.lazy";
import { GENZSHOP_PROVIDER } from "../core/auth-keys.ts";
import { genzshopVisibleContent } from "../core/genzshop-output.ts";
import { DEFAULT_STUDY_MODE, type StudyMode } from "../core/settings.ts";
import { capturePreparedBackgroundPayload } from "./background-capture.ts";
import { DYNAMIC_GUIDANCE_BOUNDARY } from "./prompt-prefix.ts";

const { id: provider, label, envVar, baseUrl, models: builtins } = GENZSHOP_PROVIDER;
const limits = { fast: 4096, balanced: 8192, deep: 16_384 } satisfies Record<StudyMode, number>;
const endpoint = new URL("/v1/messages", baseUrl);
const api = anthropicMessagesApi();
let readManualModels: () => readonly string[] = () => [];

export function configureGenzshopModelSource(read: () => readonly string[]): void {
	readManualModels = read;
}

export function createGenzshopProvider() {
	const getModels = (): Model<"anthropic-messages">[] => [...new Set([...builtins, ...readManualModels()])].map((id) => ({
		id, name: id, provider, api: "anthropic-messages", baseUrl, input: ["text"],
		reasoning: true, thinkingLevelMap: { minimal: null, xhigh: null, max: null },
		compat: { supportsMessageThreads: false },
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		// Conservative context budget for the app’s planning. Output has its own cap.
		contextWindow: 128_000, maxTokens: limits.deep,
	}));
	return {
		...createProvider({
			id: provider, name: label, models: getModels(),
			auth: { apiKey: { name: label, resolve: async () => {
				const apiKey = process.env[envVar];
				return apiKey ? { auth: { apiKey }, source: envVar } : undefined;
			} } },
			api,
		}),
		getModels, getAllModels: getModels,
	};
}

export function streamGenzshop(
	model: Model<"anthropic-messages">,
	context: Parameters<StreamFunction>[1],
	options: SimpleStreamOptions,
	mode = DEFAULT_STUDY_MODE,
) {
	const cap = limits[mode];
	const bounded = (value: unknown) => typeof value === "number" && Number.isFinite(value) && value >= 1
		? Math.min(Math.floor(value), cap) : cap;
	const maxTokens = bounded(options.maxTokens);
	const effort = options.reasoning;
	const apiKey = process.env[envVar];
	if (!apiKey) return lazyStream(model, async () => { throw new Error("Hãy thêm GENZSHOP_API_KEY trong Nhà cung cấp."); });
	const fetch = options.fetch ?? globalThis.fetch;
	const source = api.streamSimple(model, context, {
		...options, apiKey,
		maxTokens, reasoning: undefined,
		fetch: (input, init) => {
			const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
			if (url.origin !== endpoint.origin || url.pathname !== endpoint.pathname) {
				throw new Error("Địa chỉ yêu cầu GenZ Shop không hợp lệ.");
			}
			const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
			headers.set("x-api-key", apiKey);
			headers.set("Authorization", `Bearer ${apiKey}`);
			headers.delete("anthropic-beta");
			return fetch(endpoint, { ...init, headers, redirect: "error" });
		},
		onPayload: async (payload, target) => {
			const replacement = await options.onPayload?.(payload, target);
			const request = (replacement ?? payload) as Record<string, unknown>;
			const prepared: Record<string, unknown> = { ...request, model: model.id, max_tokens: Math.min(maxTokens, bounded(request.max_tokens)) };
			if (Array.isArray(request.system)) {
				prepared.system = request.system.flatMap((block) => {
					if (block?.type !== "text" || typeof block.text !== "string" || !block.cache_control) return [block];
					const boundary = block.text.lastIndexOf(DYNAMIC_GUIDANCE_BOUNDARY);
					if (boundary <= 0) return [block];
					return [{ ...block, text: block.text.slice(0, boundary) }, { type: "text", text: block.text.slice(boundary) }];
				});
			}
			delete prepared.thinking;
			delete prepared.output_config;
			if (effort === "low" || effort === "medium" || effort === "high") {
				prepared.thinking = { type: "adaptive" };
				prepared.output_config = { effort };
			}
			capturePreparedBackgroundPayload(prepared, target);
			return prepared;
		},
	});
	async function* events() {
		for await (const event of source) {
			if (event.type === "done") {
				// The signature arrives at block close. At message completion we
				// also know whether the gateway delivered ordinary visible text.
				const content = genzshopVisibleContent(event.message);
				yield content === event.message.content ? event : { ...event, message: { ...event.message, content } };
			} else {
				yield event;
			}
		}
	}
	return lazyStream(model, async () => events(), undefined, options.signal);
}
