/**
 * The model catalog's server surface (model-control wave, 2026-09-12;
 * federated since the model-slots wave, 2026-09-20): pi-ai's catalog for
 * every KEYED provider, projected to client-safe DTOs for the picker (GET
 * /api/models), plus the validation gate for settings writes (PUT
 * /api/settings/* — the per-chat settings PUT is retired from the UI;
 * legacy records' per-chat overrides still resolve server-side).
 *
 * pi-ai owns ALL the data: the catalog (id/name/cost/context/modality/
 * thinkingLevelMap) and the per-model thinking truth
 * (getSupportedThinkingLevels / clampThinkingLevel). This module only
 * projects and validates — no second registry to drift out of sync.
 *
 * Federation: `getModels()` is called per keyed provider (federated, the
 * model-slots wave), so a provider appears in the picker exactly when its
 * key is present — piModels() in src/agent/models.ts owns the provider
 * set; nothing here changes.
 */

import { clampThinkingLevel, getSupportedThinkingLevels, type Api, type Model } from "@earendil-works/pi-ai";
import { getBuiltinModels } from "@earendil-works/pi-ai/providers/all";
import type { ThinkingLevel } from "@earendil-works/pi-agent-core";
import { manualOpenRouterModel, piModels } from "../agent/models.ts";
import { customProviderAvailable } from "./custom-provider.ts";
import { resolveAgentRoute } from "../core/agent-routing.ts";
import { resolveStudyMode } from "../core/settings-resolution.ts";
import { chatGPTConnected, chatGPTModel, chatGPTModels, chatGPTStatus, refreshChatGPTModels } from "../agent/chatgpt-bridge.ts";
import { NATIVE_SUBSCRIPTIONS } from "../core/contracts/subscriptions.ts";
import { nativeSubscriptionId, nativeSubscriptionConnected, nativeSubscriptionModel, nativeSubscriptionModels, refreshSubscriptionModels } from "../agent/subscription-bridge.ts";

export async function refreshConnectionCatalog(provider?: string, { notifyCatalogReaders = true } = {}): Promise<void> {
	await Promise.all([
		// The subscription bridge still trusts only the bundled OpenAI catalog.
		!provider || provider === "chatgpt" ? refreshChatGPTModels(getBuiltinModels("openai").filter((m): m is Model<"openai-responses"> => m.api === "openai-responses"), notifyCatalogReaders) : Promise.resolve(),
		!provider || nativeSubscriptionId(provider) ? refreshSubscriptionModels() : Promise.resolve(),
	]);
}
function connectionModel(provider: string, id: string): Model<Api> | undefined {
	if (provider === CLAUDE_CODE_PROVIDER && !claudeCodeAvailable()) return undefined;
	return provider === "chatgpt" ? chatGPTModel(id) : nativeSubscriptionId(provider) ? nativeSubscriptionModel(provider, id) : piModels().getModel(provider, id);
}
function connectionProviderIds(): string[] { return [...piModels().getProviders().map((p) => p.id), "chatgpt", ...NATIVE_SUBSCRIPTIONS.map((p) => p.logicalId)]; }
import { settingsStore } from "../store/settings.ts";
import { effectiveSettings } from "./stores.ts";
import { providerKeyPresent } from "./keys.ts";
import type { ChatSettings } from "../core/contracts/chat.ts";
import { STUDY_AGENT_ROLES, STUDY_MODES, isMappedModelId, type AgentModelRef, type StudyModelsSettings, type UserSettings } from "../core/settings.ts";
import type {
	CatalogDefaults,
	CatalogProvider,
	ModelCatalogEntry,
	ModelCatalogResponse,
	RolePins,
	SlotPins,
} from "../core/contracts/models.ts";
import type { ModelCatalogHttpResponse } from "../core/contracts/model-catalog-http.ts";
import type { EffectiveModelSpec, EffectiveSlot } from "../core/settings-resolution.ts";
import { AUTH_PROVIDER_KEYS, CUSTOM_PROVIDER, GENZSHOP_PROVIDER } from "../core/auth-keys.ts";
import { claudeCodeAvailable } from "./claude-code-config.ts";
import { CLAUDE_CODE_PROVIDER } from "../agent/claude-code/constants.ts";
import {
	BACKGROUND_MODEL_ROLES,
	MODEL_SLOTS,
	customProviderUsable,
	type BackgroundModelRole,
	type ModelSlotName,
	type ModelsSettings,
} from "../core/settings.ts";

/** The picker's client-safe model entry (contract: core/contracts/models.ts). */
export type ModelDto = ModelCatalogEntry;

/**
 * The conversation agents' resolved default (pure form — the strong slot
 * in, CatalogDefaults out; `catalogDefaults()` below is the fs wrapper).
 * PER-SESSION MODELS (owner, 2026-09-28): every session owns its model +
 * thinking level from birth, stamped verbatim from the strong slot — the
 * STRONG SLOT IS THE NEW-SESSION DEFAULT, and the resolve-time fallback
 * for legacy settings-less records. BYOK (owner, 2026-09-22): there is no
 * factory floor — when the strong slot names no model, the default is
 * NULL and the turn gate refuses with the 503 models_not_configured
 * envelope. An unset thinkingLevel resolves from DEFAULT_THINKING_ORDER at
 * engine build (reported as absent here).
 */
export function catalogDefaultsFor(
	strong: EffectiveSlot | null,
): CatalogDefaults | null {
	const model = strong ? { provider: strong.provider, id: strong.id } : undefined;
	if (!model) return null;
	const level = strong?.thinkingLevel;
	return {
		model,
		...(level !== undefined ? { thinkingLevel: level } : {}),
	};
}

/** Default teaching model for the configured study mode. */
export function catalogDefaults(): CatalogDefaults | null {
	const settings = settingsStore.readSettings();
	const route = resolveAgentRoute({ role: "teaching", studyMode: resolveStudyMode(settings?.general), settings });
	return route ? { model: route.model, thinkingLevel: route.thinkingLevel } : null;
}

/** Project the resolved per-role specs to the client DTO (pure — the
 *  settings UI's "Default: <actual pinned model>" caption reads this).
 *  BYOK (owner, 2026-09-22): an empty chain projects to NULL — the caption
 *  honestly shows "not configured", never a phantom default. */
export function rolePinsFor(
	models: Record<BackgroundModelRole, EffectiveModelSpec | undefined>,
): RolePins {
	const pins = {} as RolePins;
	for (const role of BACKGROUND_MODEL_ROLES) {
		const spec = models[role];
		pins[role] = spec
			? {
					model: { provider: spec.provider, id: spec.id },
					...(spec.thinkingLevel !== undefined ? { thinkingLevel: spec.thinkingLevel } : {}),
				}
			: null;
	}
	return pins;
}

/** Project the active default mode onto the plugin catalog’s worker role IDs. */
export function catalogRolePins(): RolePins {
	const settings = settingsStore.readSettings();
	const studyMode = resolveStudyMode(settings?.general);
	const background = resolveAgentRoute({ role: "background", studyMode, settings });
	const teaching = resolveAgentRoute({ role: "teaching", studyMode, settings });
	return rolePinsFor(Object.fromEntries(BACKGROUND_MODEL_ROLES.map((role) => {
		const route = role === "sideQuestion" ? teaching : background;
		return [role, route && { ...route.model, thinkingLevel: route.thinkingLevel }];
	})) as Parameters<typeof rolePinsFor>[0]);
}

/** Keep the SDK slot IDs mapped to the current defaults for older plugins. */
export function catalogSlots(): SlotPins {
	const settings = settingsStore.readSettings();
	const studyMode = resolveStudyMode(settings?.general);
	const roles = { strong: "teaching", cheap: "background", vision: "teaching" } as const;
	const pins = {} as SlotPins;
	for (const name of MODEL_SLOTS) {
		const route = resolveAgentRoute({ role: roles[name], studyMode, settings });
		const cacheRetention = settings?.models?.[name]?.cacheRetention;
		pins[name] = route ? {
			model: route.model,
			thinkingLevel: route.thinkingLevel,
			...(cacheRetention !== undefined ? { cacheRetention } : {}),
		} : null;
	}
	return pins;
}

/** The providers surface (model slots wave, 2026-09-20): one row per
 *  plain-key model provider (core/auth-keys.ts's pi-ai-derived table),
 *  with keyPresent read env-wins through the keys seam, fresh per call —
 *  saving a key immediately federates the provider into the picker. */
export function catalogProviders(): CatalogProvider[] {
	piModels();
	return AUTH_PROVIDER_KEYS.map((p) => ({
		id: p.id,
		envVar: p.envVar,
		keyPresent: providerKeyPresent(p.id),
	})).concat([
		{ id: "chatgpt", envVar: "", keyPresent: chatGPTConnected() },
		{ id: CLAUDE_CODE_PROVIDER, envVar: "", keyPresent: claudeCodeAvailable() },
		...NATIVE_SUBSCRIPTIONS.map((p) => ({ id: p.logicalId, envVar: "", keyPresent: nativeSubscriptionConnected(p.providerId) })),
		// The custom endpoint: a row only when usable (base URL set). keyPresent
		// reflects usability, not key presence (keyless local servers are allowed).
		...(customProviderUsable(effectiveSettings().customProvider)
			? [{ id: CUSTOM_PROVIDER.id, envVar: CUSTOM_PROVIDER.envVar, keyPresent: customProviderAvailable() }]
			: []),
	]).sort((a, b) => a.id.localeCompare(b.id));
}

/** The providers whose key is present — the picker federates exactly
 *  these (a keyless provider's models are unreachable by design; the
 *  Keys page is the discovery surface, same discipline as search). */
function keyedProviderIds(): Set<string> {
	return new Set(catalogProviders().filter((p) => p.keyPresent).map((p) => p.id));
}

/** Project one catalog model to the client DTO. */
export function toModelDto(model: Model<Api>): ModelDto {
	return {
		id: model.id,
		name: model.name,
		provider: model.provider,
		reasoning: model.reasoning,
		input: [...model.input],
		supportedLevels: getSupportedThinkingLevels(model),
		cost: model.provider === CLAUDE_CODE_PROVIDER || model.provider === CUSTOM_PROVIDER.id || model.provider === GENZSHOP_PROVIDER.id ? null : {
			input: model.cost.input,
			output: model.cost.output,
			cacheRead: model.cost.cacheRead,
			cacheWrite: model.cost.cacheWrite,
		},
		contextWindow: model.provider === CLAUDE_CODE_PROVIDER ? null : model.contextWindow,
		maxTokens: model.provider === CLAUDE_CODE_PROVIDER ? null : model.maxTokens,
	};
}

/** The live-limits index (context-meter amendment, owner 2026-09-23):
 *  provider:id → contextWindow from pi's catalog, over the SAME keyed
 *  providers the picker federates. Native CLI aliases are excluded:
 *  only a session-specific CLI report can provide their denominator.
 *  For other models the stats-bar join holds /api/models' copy,
 *  and the activity feed (observability.ts) resolves job limits
 *  server-side through this. No hardcoded fallback exists anywhere:
 *  a model missing here reads limit-null (usage-only, honest render). */
export function catalogContextLimits(): Map<string, number> {
	const keyed = keyedProviderIds();
	const index = new Map<string, number>();
	for (const provider of piModels().getProviders()) {
		if (!keyed.has(provider.id) || provider.id === CLAUDE_CODE_PROVIDER) continue;
		for (const model of piModels().getModels(provider.id)) {
			index.set(`${provider.id}:${model.id}`, model.contextWindow);
		}
	}
	for (const model of [...chatGPTModels(), ...nativeSubscriptionModels()]) index.set(`${model.provider}:${model.id}`, model.contextWindow);
	return index;
}

/** The full picker payload: every model of every configured provider
 *  (sorted by provider then id — stable, diff-friendly) + the config
 *  defaults a settings-less chat runs + the background roles' resolved
 *  pins (the settings UI's per-role default captions). */
export function modelCatalog(): ModelCatalogResponse {
	const keyed = keyedProviderIds();
	const settings = settingsStore.readSettings();
	const openRouterIds = new Set(STUDY_MODES.flatMap((mode) => STUDY_AGENT_ROLES.flatMap((role) => {
		const slot = settings?.studyModels?.[mode]?.[role];
		return slot?.provider === "openrouter" ? [slot.model] : [];
	})));
	const models = piModels()
		.getProviders()
		.filter((p) => keyed.has(p.id))
		.flatMap((p) => piModels().getModels(p.id))
		.map(toModelDto)
		.concat(keyed.has("openrouter") ? [...openRouterIds].flatMap((id) => {
			if (piModels().getModel("openrouter", id)) return [];
			const model = manualOpenRouterModel(id);
			return model ? [{ ...toModelDto(model), cost: null, contextWindow: null }] : [];
		}) : [])
		.sort((a, b) => (a.provider === b.provider ? a.id.localeCompare(b.id) : a.provider.localeCompare(b.provider)))
		.concat([...chatGPTModels(), ...nativeSubscriptionModels()].map(toModelDto));
	return {
		models,
		defaults: catalogDefaults(),
		rolePins: catalogRolePins(),
		slots: catalogSlots(),
		providers: catalogProviders(),
	};
}

/** App-only projection. Plugin inference keeps the last-known catalog's public shape. */
export function modelCatalogHttp(): ModelCatalogHttpResponse {
	const catalog = modelCatalog();
	const catalogError = chatGPTStatus().catalogError;
	const settings = settingsStore.readSettings();
	const routingModels = settings?.claudeCode?.enabled && !catalog.providers.some(({ id, keyPresent }) => id === CLAUDE_CODE_PROVIDER && keyPresent)
		? piModels().getModels(CLAUDE_CODE_PROVIDER).map(toModelDto) : undefined;
	return {
		...catalog,
		studyModels: settings?.studyModels,
		defaultStudyMode: resolveStudyMode(settings?.general),
		...(routingModels?.length ? { routingModels } : {}),
		providers: catalog.providers.map((provider) => provider.id === "chatgpt" && catalogError
			? { ...provider, catalogError }
			: provider),
	};
}

/** One validated outcome for a settings write. */
export type SettingsValidation =
	| { ok: true }
	| { ok: false; error: string; supported?: ThinkingLevel[] };

/** Validate a picker write against the catalog (the settings route's gate).
 *  `settings` is replace-whole: absent fields mean "config default".
 *  - model: provider must be configured, id must exist in its catalog.
 *  - thinkingLevel: must be in the resolved model's supported list —
 *    the model the picker writes against (settings.model, else config's
 *    prober/teacher pin; one controller, so the two specs share it). */
export function validateChatSettings(settings: ChatSettings, savedModel?: AgentModelRef): SettingsValidation {
	const providers = connectionProviderIds();
	if (settings.model) {
		const { provider, id } = settings.model;
		if (!providers.includes(provider)) {
			return { ok: false, error: `Unknown provider "${provider}" — configured: ${providers.join(", ")}` };
		}
		const saved = savedModel?.provider === provider && savedModel.id === id;
		const manual = provider === "openrouter" && manualOpenRouterModel(id)
			&& (saved || modelCatalog().models.some((model) => model.provider === provider && model.id === id));
		if (!connectionModel(provider, id) && !manual) {
			return { ok: false, error: `No model "${id}" in the ${provider} catalog` };
		}
	}
	// BYOK interlude (owner, 2026-09-22): thinking levels NEVER reject a
	// write — a model swap with a pinned level JUST WORKS. The WRITE clamps
	// the pin to the new model's nearest supported level (clampChatLevel
	// below, applied by the routes) and stores the clamped result; a bare
	// level with no model anywhere rides unchecked and clamps against
	// whatever the chain later holds at engine build.
	return { ok: true };
}

export function prepareStudyModelSettings(settings: StudyModelsSettings, record: UserSettings):
	{ ok: true; settings: UserSettings } | { ok: false; error: string } {
	const next = { ...record, studyModels: settings };
	function validate(ref: AgentModelRef): string | undefined {
		const cliEnabled = ref.provider === CLAUDE_CODE_PROVIDER && record.claudeCode?.enabled;
		const model = cliEnabled ? piModels().getModel(ref.provider, ref.id) : connectionModel(ref.provider, ref.id);
		if (model) return;
		if (!isMappedModelId(ref.id)) return "ID mô hình không hợp lệ.";
		if (cliEnabled) {
			const manualModels = [...new Set([...(next.claudeCode?.manualModels ?? []), ref.id])];
			next.claudeCode = { ...next.claudeCode, manualModels };
		} else if (ref.provider === CUSTOM_PROVIDER.id && next.customProvider && customProviderAvailable()) {
			const { models = [], manualModels = [] } = next.customProvider;
			if (models.some(({ id }) => id === ref.id)) return;
			if (models.length >= 10_000) return "Danh sách mô hình tùy chỉnh đã đạt giới hạn.";
			next.customProvider = {
				...next.customProvider, models: [...models, { id: ref.id, image: true }],
				manualModels: [...new Set([...manualModels, ref.id])],
			};
		} else if (ref.provider === GENZSHOP_PROVIDER.id && providerKeyPresent(ref.provider)) {
			const manualModels = [...new Set([...(next.genzshop?.manualModels ?? []), ref.id])];
			next.genzshop = { manualModels };
		} else if (ref.provider !== "openrouter" || !providerKeyPresent(ref.provider)) {
			return "Không tìm thấy mô hình đã chọn trong danh mục.";
		}
	}
	for (const mode of STUDY_MODES) {
		for (const role of STUDY_AGENT_ROLES) {
			const slot = settings[mode]?.[role];
			const saved = record.studyModels?.[mode]?.[role];
			if (!slot || (slot.provider === saved?.provider && slot.model === saved.model)) continue;
			const error = validate({ provider: slot.provider, id: slot.model });
			if (error) return { ok: false, error };
		}
	}
	return { ok: true, settings: next };
}

/** Validate introduced/replaced model selections, not unchanged saved pins.
 * A disconnected subscription loses its available catalog, but its stored
 * selections must not prevent repairing another slot or editing thinking.
 * Only the SAME slot's provider+id can pass through; runtime admission stays
 * separate. Callers without a stored section retain strict catalog checking. */
export function validateModelsSettings(settings: ModelsSettings, stored?: ModelsSettings): SettingsValidation {
	for (const name of MODEL_SLOTS) {
		const slot = settings[name];
		if (!slot) continue;
		const previous = stored?.[name]?.model;
		if (slot.model && previous && slot.model.provider === previous.provider && slot.model.id === previous.id) continue;
		const verdict = validateSlotSpec(name, slot);
		if (!verdict.ok) return verdict;
	}
	return { ok: true };
}

function validateSlotSpec(name: ModelSlotName, slot: { model?: { provider: string; id: string }; thinkingLevel?: ThinkingLevel }): SettingsValidation {
	const providers = connectionProviderIds();
	if (slot.model) {
		const { provider, id } = slot.model;
		if (!providers.includes(provider)) {
			return { ok: false, error: `Unknown provider "${provider}" — configured: ${providers.join(", ")}` };
		}
		if (!connectionModel(provider, id)) {
			return { ok: false, error: `No model "${id}" in the ${provider} catalog` };
		}
	}
	// BYOK interlude (owner, 2026-09-22): the supported-level verdict is
	// DEAD — a slot write with a pinned level never rejects; the WRITE
	// clamps the level to the model's nearest supported (clampModelsLevels
	// below, applied by the route) and stores the clamped result.
	return { ok: true };
}

// ─── clamp-on-write (owner ruling, interlude 2026-09-22) ─────────────────────
// A model swap with a pinned thinking level must JUST WORK: the pin
// translates to the new model's nearest supported level — pi's
// clampThinkingLevel, the SAME translation piEngineForSpec applies at
// runtime — and the clamped value is what lands in the record. The
// server is the truth: the record shows the clamped level after write.

/** Clamp one level against one model. Preserve the preference when metadata
 *  is unavailable for an unchanged saved pin; runtime clamps after reconnect. */
function clampLevelFor(provider: string, id: string, level: ThinkingLevel): ThinkingLevel {
	const model = connectionModel(provider, id);
	return model ? clampThinkingLevel(model, level) : level;
}

/** The models-section write's level translation: every slot's pinned
 *  thinkingLevel clamps against THE SLOT'S OWN model (the parser requires
 *  a model on every slot write — owner, 2026-09-22). Pure: catalog in,
 *  clamped section out; the route applies it after validation. */
export function clampModelsLevels(settings: ModelsSettings): ModelsSettings {
	const out: ModelsSettings = {};
	for (const name of MODEL_SLOTS) {
		const slot = settings[name];
		if (!slot) continue;
		out[name] =
			slot.model && slot.thinkingLevel !== undefined
				? {
						...slot,
						thinkingLevel: clampLevelFor(slot.model.provider, slot.model.id, slot.thinkingLevel),
					}
				: slot;
	}
	return out;
}

/** The chat-section write's level translation: a pinned thinkingLevel
 *  clamps against the body's own model, else the record's resolved strong
 *  slot (the conversation chain's fallback — what a settings-less chat
 *  would run). No model anywhere → rides unchecked (runtime clamps at
 *  engine build; the turn gate refuses the model-less chat anyway). */
export function clampChatLevel(settings: ChatSettings, strong: EffectiveSlot | null, routedModel?: ChatSettings["model"]): ChatSettings {
	if (settings.thinkingLevel === undefined || settings.thinkingLevel === "auto") return settings;
	const model = routedModel ?? settings.model ?? strong;
	const provider = model?.provider;
	const id = model?.id;
	if (!provider || !id) return settings;
	return { ...settings, thinkingLevel: clampLevelFor(provider, id, settings.thinkingLevel) };
}
