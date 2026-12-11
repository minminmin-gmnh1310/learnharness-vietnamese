import { AGENT_ROUTE_FALLBACK_LIMIT, AGENT_ROUTING_ROLES, type AgentModelRef, type AgentRecommendationStrategy, type AgentRoutingRole, type AgentRoutingSettings, type RoutingReasoningEffort } from "./settings.ts";

export interface OpenRouterFreeModel {
	id: string;
	name: string;
	created: number;
	contextLength: number;
	maxCompletionTokens?: number;
	supportsTools: boolean;
	supportsReasoning: boolean;
	reasoningMandatory?: boolean;
	supportsVision: boolean;
}

export interface OpenRouterFreeCatalog {
	fetchedAt: number | null;
	models: OpenRouterFreeModel[];
	coolingDown: string[];
	refreshFailed?: boolean;
}

export type OpenRouterCapabilities = Pick<OpenRouterFreeModel, "supportsTools" | "supportsReasoning" | "supportsVision">;
type SelectableModel = AgentModelRef & { openrouterFree?: OpenRouterCapabilities };

export function openRouterModelSelectable(model: SelectableModel, freeOnly = true): boolean {
	return !freeOnly || model.provider !== "openrouter" || (model.id !== "openrouter/free" && !!model.openrouterFree);
}

export function openRouterModelRank({ openrouterFree }: SelectableModel): number {
	return Number(!!openrouterFree?.supportsTools && !!openrouterFree.supportsReasoning);
}

export function openRouterCapabilityHints(capabilities?: OpenRouterCapabilities): string {
	if (!capabilities) return "";
	return [capabilities.supportsTools && "Tools", capabilities.supportsReasoning && "Reasoning", capabilities.supportsVision && "Vision"].filter(Boolean).join(" · ");
}

export const OPENROUTER_HIDDEN_SELECTION = "Đang dùng · ngoài danh sách miễn phí đã xác minh";

export const OPENROUTER_CATALOG_TTL = 24 * 60 * 60 * 1000;
export const OPENROUTER_COOLDOWN = 15 * 60 * 1000;

export function isOpenRouterFree(ref: AgentModelRef): boolean {
	return ref.provider === "openrouter" && (ref.id.endsWith(":free") || ref.id === "openrouter/free");
}

export function supportsOpenRouterRole(model: OpenRouterFreeModel, role: AgentRoutingRole): boolean {
	if (role === "vision") return model.supportsVision;
	return role === "background" || model.supportsTools;
}

function score(model: OpenRouterFreeModel, role: AgentRoutingRole): number {
	const family = model.id.toLowerCase();
	const light = /\b(flash|lightning|lite|mini|small)\b/.test(family);
	const reasoningFamily = /\b(deepseek|qwen|gemini|gpt-oss|kimi)\b/.test(family);
	const context = Math.min(model.contextLength, 256_000) / 16_000;
	const output = Math.min(model.maxCompletionTokens ?? 0, 32_768) / 4096;
	const capacity = context + output;
	if (role === "background") return 24 * Number(light) + 12 * Number(model.supportsTools) + capacity / 4;
	if (role === "vision") return 30 * Number(model.supportsReasoning) + 6 * Number(model.supportsTools) + capacity / 2;
	if (role === "extractor") return 8 * Number(model.supportsReasoning) + capacity + 3 * Number(light);
	return 32 * Number(model.supportsReasoning) + 6 * Number(reasoningFamily) + capacity +
		12 * Number(model.contextLength >= (role === "teacher" ? 64_000 : 128_000));
}

export function rankOpenRouterModels(
	models: readonly OpenRouterFreeModel[],
	role: AgentRoutingRole,
	coolingDown: ReadonlySet<string> = new Set(),
): OpenRouterFreeModel[] {
	return models.filter((model) => model.id.endsWith(":free") && supportsOpenRouterRole(model, role))
		.map((model) => ({ model, score: score(model, role) + model.created / (180 * 86400) }))
		.sort((a, b) =>
			Number(coolingDown.has(a.model.id)) - Number(coolingDown.has(b.model.id)) ||
			b.score - a.score ||
			(a.model.id < b.model.id ? -1 : a.model.id === b.model.id ? 0 : 1))
		.map(({ model }) => model);
}

const recommendedEffort: Record<AgentRoutingRole, RoutingReasoningEffort> = {
	teacher: "auto", verifier: "high", vision: "high", extractor: "low", background: "low",
};

export function recommendAgentRoutes(
	catalog: OpenRouterFreeCatalog,
	current: AgentRoutingSettings,
	strategy: AgentRecommendationStrategy,
	baselineSupportsReasoning = false,
): AgentRoutingSettings {
	const next = { ...current, strategy };
	const coolingDown = new Set(catalog.coolingDown);
	for (const role of AGENT_ROUTING_ROLES) {
		const candidates = rankOpenRouterModels(catalog.models, role, coolingDown);
		const hybrid = strategy === "hybrid_baseline";
		const primary = hybrid && role === "teacher"
			? candidates.find(({ supportsReasoning, contextLength }) => supportsReasoning && contextLength >= 128_000)
			: candidates[0];
		if (hybrid && (role === "verifier" || (role === "teacher" && !primary))) {
			if (current.baseline) next[role] = {
				...current[role], model: current.baseline, fallbacks: undefined,
				...(baselineSupportsReasoning ? { reasoningEffort: recommendedEffort[role] } : {}),
			};
		} else if (primary) {
			next[role] = {
				...current[role],
				model: { provider: "openrouter", id: primary.id },
				...(primary.supportsReasoning ? { reasoningEffort: recommendedEffort[role] } : {}),
				fallbacks: candidates.filter(({ id }) => id !== primary.id).slice(0, AGENT_ROUTE_FALLBACK_LIMIT)
					.map(({ id }) => ({ provider: "openrouter", id })),
			};
		}
	}
	return next;
}
