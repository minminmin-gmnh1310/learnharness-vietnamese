"use client";

import { useEffect, useState } from "react";
import { useModelCatalog } from "@/components/model-catalog";
import {
	AGENT_ROLE_LABELS, AGENT_ROUTING_ROLES, AGENT_ROUTE_FALLBACK_LIMIT, CLAUDE_CODE_PROVIDER, CUSTOM_PROVIDER,
	ROUTING_REASONING_LABELS, isMappedModelId, isRoutingReasoningEffort, resolveAgentRoute, sameAgentModel,
	type AgentModelRef, type AgentRecommendationStrategy, type AgentRouteSettings, type AgentRoutingRole, type AgentRoutingSettings, type RoutingReasoningEffort, type UserSettings,
	OPENROUTER_CATALOG_TTL, recommendAgentRoutes, type OpenRouterFreeCatalog, type OpenRouterFreeModel,
	OPENROUTER_HIDDEN_SELECTION, openRouterCapabilityHints, openRouterModelRank, openRouterModelSelectable, type OpenRouterCapabilities,
} from "@/src/core";

const descriptions: Record<AgentRoutingRole, string> = {
	teacher: "Khảo sát kiến thức, lập kế hoạch, giảng bài và ghi vào vở.",
	verifier: "Luyện tập, chấm bài và kiểm tra câu trả lời ở chế độ Học sâu.",
	vision: "Đọc ảnh đính kèm, biểu đồ và trang PDF.",
	extractor: "Trích xuất, kiểm tra và liên kết kiến thức theo môn học.",
	background: "Quét Sổ lỗi và tóm tắt phiên học.",
};

const fieldClass = "min-w-0 rounded-md border border-border bg-background px-2 py-1.5 text-xs";
const buttonClass = "rounded-md border border-border px-2 py-1 text-xs disabled:opacity-50";
const freeCatalogUrl = "/api/openrouter/free-models";

function ModelPairPicker({ label, models, providerIds, manualProviders, selected, selectionHint, disabled, select }: {
	label: string;
	models: (AgentModelRef & { openrouterFree?: OpenRouterCapabilities })[];
	providerIds?: readonly string[];
	manualProviders?: ReadonlySet<string>;
	selected?: AgentModelRef;
	selectionHint?: string;
	disabled: boolean;
	select: (value?: AgentModelRef) => void;
}) {
	const [draft, setDraft] = useState<string>();
	const [manual, setManual] = useState(false);
	const [manualId, setManualId] = useState("");
	const provider = draft ?? selected?.provider ?? "";
	const modelId = provider === selected?.provider ? selected.id : "";
	const providers = [...new Set([...(providerIds ?? []), ...models.map((model) => model.provider), ...(selected ? [selected.provider] : [])])];
	const candidates = models.filter((model) => model.provider === provider);
	const ids = candidates.map(({ id }) => id);
	const saveManual = () => {
		if (!disabled && isMappedModelId(manualId) && !ids.includes(manualId)) select({ provider, id: manualId });
	};
	return <div className="grid min-w-0 gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
		<select className={fieldClass} aria-label={`Nhà cung cấp · ${label}`} value={provider} disabled={disabled}
			onChange={(event) => {
				const value = event.currentTarget.value;
				setDraft(value || undefined);
				setManual(false);
				setManualId("");
				if (!value && selected) select();
			}}>
			<option value="">{selected ? "Bỏ chọn nhà cung cấp" : "Chọn nhà cung cấp"}</option>
			{providers.map((id) => <option key={id} value={id}>{id === CLAUDE_CODE_PROVIDER ? "Claude Code CLI" : id === CUSTOM_PROVIDER.id ? "Proxy tùy chỉnh" : id}</option>)}
		</select>
		<select className={fieldClass} aria-label={`Mô hình · ${label}`} value={modelId} disabled={disabled || !provider}
			onChange={(event) => {
				const id = event.currentTarget.value;
				if (ids.includes(id)) select({ provider, id });
			}}>
			<option value="" disabled>Chọn mô hình</option>
			{modelId && !ids.includes(modelId) && <option value={modelId} disabled>{modelId}{selectionHint && ` · ${selectionHint}`}</option>}
			{candidates.map(({ id, openrouterFree }) => <option key={id} value={id}>
				{id}{openRouterCapabilityHints(openrouterFree) && ` · ${openRouterCapabilityHints(openrouterFree)}`}
			</option>)}
		</select>
		{manualProviders?.has(provider) && (manual
			? <div className="flex min-w-0 gap-2 sm:col-span-2">
				<input className={`${fieldClass} flex-1`} aria-label={`ID mô hình tùy chỉnh · ${label}`} placeholder="ID mô hình tùy chỉnh"
					value={manualId} disabled={disabled} onInput={(event) => setManualId(event.currentTarget.value)}
					onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); saveManual(); } }} />
				<button type="button" className={buttonClass} disabled={disabled || !isMappedModelId(manualId) || ids.includes(manualId)} onClick={saveManual}>Lưu ID</button>
			</div>
			: <button type="button" className={`${buttonClass} justify-self-start sm:col-span-2`} disabled={disabled} onClick={() => setManual(true)}
				aria-label={`Nhập ID khác · ${label}`}>Nhập ID khác</button>)}
	</div>;
}

function Capabilities({ model }: { model?: OpenRouterFreeModel }) {
	if (!model) return null;
	return <span className="inline-flex flex-wrap gap-1">
		{(Object.entries({ Tools: model.supportsTools, Reasoning: model.supportsReasoning, Vision: model.supportsVision }))
			.filter(([, enabled]) => enabled).map(([name]) => <span key={name} className="rounded bg-muted px-1 text-[10px]">{name}</span>)}
	</span>;
}

export function AgentRoutingSettingsPanel({ settings, save }: {
	settings: UserSettings;
	save: (next: AgentRoutingSettings) => Promise<boolean>;
}) {
	const { catalog, refresh: refreshModels } = useModelCatalog();
	const [saving, setSaving] = useState(false);
	const [refreshing, setRefreshing] = useState(false);
	const [freeCatalog, setFreeCatalog] = useState<OpenRouterFreeCatalog>();
	const [catalogNotice, setCatalogNotice] = useState("");
	const routing = settings.agentRouting;
	const freeOnly = routing?.openrouterFreeOnly !== false;
	const strategy = routing?.strategy ?? "free_first";
	const freeModels = new Map(freeCatalog?.models.map((model) => [model.id, model]));
	const details = (ref?: AgentModelRef) => ref?.provider === "openrouter" ? freeModels.get(ref.id) : undefined;
	const providerIds = catalog?.providers.filter(({ id, keyPresent }) => keyPresent || id === CUSTOM_PROVIDER.id).map(({ id }) => id) ?? [];
	const manualProviders = new Set<string>();
	if (settings.claudeCode?.enabled || providerIds.includes(CLAUDE_CODE_PROVIDER)) manualProviders.add(CLAUDE_CODE_PROVIDER);
	if (catalog?.providers.some(({ id, keyPresent }) => id === CUSTOM_PROVIDER.id && keyPresent)) manualProviders.add(CUSTOM_PROVIDER.id);
	providerIds.push(...manualProviders);
	if (freeModels.size) providerIds.push("openrouter");
	const routeModels = [...(catalog?.models ?? []), ...(catalog?.routingModels ?? [])].map(({ provider, id, input, supportedLevels, reasoning, openrouterFree }) => ({
		provider, id, vision: input.includes("image"), reasoning,
		openrouterFree: freeCatalog && provider === "openrouter" ? freeModels.get(id) : openrouterFree,
		levels: (supportedLevels ?? []) as RoutingReasoningEffort[],
	}));
	for (const model of freeModels.values()) {
		const existing = routeModels.find((entry) => entry.provider === "openrouter" && entry.id === model.id);
		const levels = new Set<RoutingReasoningEffort>(existing?.levels);
		if (model.supportsReasoning) {
			for (const level of ["low", "medium", "high"] as const) levels.add(level);
			if (model.reasoningMandatory) levels.delete("off");
			else if (!existing?.reasoning) levels.add("off");
		}
		const entry = {
			provider: "openrouter", id: model.id, vision: model.supportsVision,
			reasoning: model.supportsReasoning || Boolean(existing?.reasoning), levels: [...levels],
			openrouterFree: model,
		};
		if (existing) Object.assign(existing, entry);
		else routeModels.push(entry);
	}
	const selectable = routeModels.filter((model) => openRouterModelSelectable(model, freeOnly))
		.sort((a, b) => openRouterModelRank(b) - openRouterModelRank(a));
	const hidden = (ref?: AgentModelRef) => !!ref && ref.provider === "openrouter" && freeOnly &&
		!selectable.some((model) => sameAgentModel(model, ref));
	const fresh = freeCatalog?.fetchedAt != null && Date.now() - freeCatalog.fetchedAt < OPENROUTER_CATALOG_TTL;

	useEffect(() => {
		const abort = new AbortController();
		const load = async () => {
			try {
				const response = await fetch(freeCatalogUrl, { signal: abort.signal });
				if (!response.ok) return;
				const latest = await response.json() as OpenRouterFreeCatalog;
				if (!abort.signal.aborted) setFreeCatalog((old) => (old?.fetchedAt ?? 0) > (latest.fetchedAt ?? 0) ? old : latest);
			} catch { /* Keep the last list through a transient local read failure. */ }
		};
		void load();
		const timer = setInterval(() => { void load(); }, 30_000);
		return () => { abort.abort(); clearInterval(timer); };
	}, []);
	async function refresh() {
		setRefreshing(true);
		try {
			const snapshot = await fetch(`${freeCatalogUrl}/refresh`, { method: "POST" }).then((response) => response.json()) as OpenRouterFreeCatalog;
			setFreeCatalog(snapshot);
			refreshModels();
			setCatalogNotice(snapshot.refreshFailed ? "Không thể đồng bộ OpenRouter. Danh sách đã lưu vẫn có thể dùng." : "");
		} catch { setCatalogNotice("Không thể đồng bộ OpenRouter."); }
		finally { setRefreshing(false); }
	}
	async function saveRouting(next: AgentRoutingSettings) {
		setSaving(true);
		try { return await save(next); }
		finally { setSaving(false); }
	}
	async function change(role: AgentRoutingRole, patch: AgentRouteSettings) {
		await saveRouting({ ...routing, [role]: { ...routing?.[role], ...patch } });
	}
	return <div className="divide-y divide-border">
		<div className="grid gap-2 px-3 py-2.5">
			<div className="flex flex-wrap items-center justify-between gap-2">
				<div>
					<h3 className="text-sm font-medium">OpenRouter Miễn phí &amp; Gợi ý tự động</h3>
					<p className="text-xs text-muted-foreground">{freeCatalog?.fetchedAt
						? `${freeModels.size} mô hình miễn phí · ${new Date(freeCatalog.fetchedAt).toLocaleString("vi-VN")}`
						: "Chưa đồng bộ danh mục OpenRouter"}</p>
				</div>
				<button type="button" className={buttonClass} disabled={refreshing} onClick={() => void refresh()}>
					{refreshing ? "Đang làm mới…" : "Làm mới danh sách"}
				</button>
			</div>
			{catalogNotice && <p role="status" className="text-xs text-muted-foreground">{catalogNotice}</p>}
			<div className="grid gap-1">
				<span className="text-xs font-medium">Baseline (tùy chọn)</span>
				<ModelPairPicker key={JSON.stringify(routing?.baseline)} label="Baseline" models={selectable} selected={routing?.baseline}
					providerIds={providerIds} manualProviders={manualProviders} disabled={saving}
					selectionHint={hidden(routing?.baseline) ? OPENROUTER_HIDDEN_SELECTION : undefined}
					select={(baseline) => void saveRouting({ ...routing, baseline })} />
			</div>
			<div className="flex flex-wrap items-center gap-2">
				<select aria-label="Chiến lược gợi ý" className={fieldClass} value={strategy} disabled={saving}
					onChange={(event) => void saveRouting({ ...routing, strategy: event.currentTarget.value as AgentRecommendationStrategy })}>
					<option value="free_first">Ưu tiên Miễn phí</option>
					<option value="hybrid_baseline">Lai thông minh theo Baseline</option>
				</select>
				<button type="button" className={buttonClass}
					disabled={saving || refreshing || !freeCatalog || freeModels.size === 0 || (strategy === "hybrid_baseline" && !routing?.baseline)}
					onClick={() => {
						if (freeCatalog) {
							const baselineSupportsReasoning = routeModels.some((entry) => entry.reasoning && sameAgentModel(entry, routing?.baseline));
							const reasoningIds = new Set(routeModels.filter((entry) => entry.provider === "openrouter" && entry.reasoning).map(({ id }) => id));
							const rankedCatalog = {
								...freeCatalog, models: freeCatalog.models.map((entry) => ({
									...entry, supportsReasoning: reasoningIds.has(entry.id),
								})),
							};
							void saveRouting(recommendAgentRoutes(rankedCatalog, routing ?? {}, strategy, baselineSupportsReasoning));
						}
					}}>Tự gợi ý theo vai trò</button>
			</div>
			<label className="flex items-center gap-2 text-xs">
				<input type="checkbox" checked={freeOnly} disabled={saving}
					onChange={(event) => void saveRouting({ ...routing, openrouterFreeOnly: event.currentTarget.checked })} />
				Chỉ hiện model miễn phí trên OpenRouter
			</label>
			<label className="flex items-center gap-2 text-xs">
				<input type="checkbox" checked={routing?.allowPaidBaselineFallback === true} disabled={saving}
					onChange={(event) => void saveRouting({ ...routing, allowPaidBaselineFallback: event.currentTarget.checked })} />
				Cho phép dự phòng sang Baseline trả phí khi hết model miễn phí
			</label>
		</div>
		{AGENT_ROUTING_ROLES.map((role) => {
			const label = AGENT_ROLE_LABELS[role];
			const row = routing?.[role];
			const candidates = selectable.filter((model) => role !== "vision" || model.vision);
			const backups = row?.fallbacks ?? [];
			const addable = candidates.filter((ref) => !sameAgentModel(ref, row?.model) && !backups.some((other) => sameAgentModel(ref, other)));
			const inheritedSettings = { ...settings, agentRouting: { ...routing, [role]: { ...row, reasoningEffort: undefined } } };
			const inheritedRoute = resolveAgentRoute({ role, studyMode: "balanced", settings: inheritedSettings });
			const effective = routeModels.find((entry) => sameAgentModel(entry, inheritedRoute?.model));
			const levels = effective?.reasoning ? ["auto" as const, ...effective.levels] : [];
			const inheritedEffort = inheritedRoute?.thinkingLevel;
			const auto = inheritedEffort === "medium" &&
				resolveAgentRoute({ role, studyMode: "fast", settings: inheritedSettings })?.thinkingLevel === "low" &&
				resolveAgentRoute({ role, studyMode: "deep", settings: inheritedSettings })?.thinkingLevel === "high";
			const inheritedLabel = !levels.length ? (effective ? "Mô hình không hỗ trợ suy luận" : "Theo mô hình được chọn")
				: auto ? `Kế thừa · ${ROUTING_REASONING_LABELS.auto}`
					: inheritedEffort ? `Kế thừa · ${ROUTING_REASONING_LABELS[inheritedEffort]}` : "Theo mức suy luận của mô hình";
			return <div key={role} data-testid={`agent-role-${role}`} className="grid gap-2 px-3 py-2.5">
				<div>
					<div className="text-sm font-medium">{label}</div>
					<p className="text-xs text-muted-foreground">{descriptions[role]}</p>
					{!row?.model && inheritedRoute && <p className="break-all text-xs text-muted-foreground">
						Kế thừa · {inheritedRoute.model.provider} / {inheritedRoute.model.id}
						{hidden(inheritedRoute.model) && ` · ${OPENROUTER_HIDDEN_SELECTION}`}
					</p>}
					<Capabilities model={details(row?.model)} />
					{fresh && row?.model?.provider === "openrouter" && row.model.id.endsWith(":free") && !details(row.model) &&
						<span className="block text-xs text-amber-700 dark:text-amber-400">
							Mô hình không còn trên OpenRouter{(backups.some((ref) => ref.id.endsWith(":free") && details(ref)) ||
								(routing?.allowPaidBaselineFallback && routing.baseline)) ? ", đang ưu tiên dự phòng" : ""}.
						</span>}
				</div>
				<div className="grid items-start gap-2 sm:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
					<ModelPairPicker key={JSON.stringify(row?.model)} label={label} models={candidates} selected={row?.model}
						providerIds={providerIds} manualProviders={manualProviders} disabled={saving}
						selectionHint={hidden(row?.model) ? OPENROUTER_HIDDEN_SELECTION : undefined}
						select={(model) => void change(role, { model })} />
					<select className={fieldClass} aria-label={`Mức suy luận · ${label}`} disabled={saving || !levels.length}
						title={row?.reasoningEffort && levels.includes(row.reasoningEffort) ? ROUTING_REASONING_LABELS[row.reasoningEffort] : inheritedLabel}
						value={row?.reasoningEffort && levels.includes(row.reasoningEffort) ? row.reasoningEffort : ""}
						onChange={(event) => {
							const value = event.currentTarget.value;
							void change(role, { reasoningEffort: isRoutingReasoningEffort(value) ? value : undefined });
						}}>
						<option value="">{inheritedLabel}</option>
						{levels.map((effort) => <option key={effort} value={effort}>{ROUTING_REASONING_LABELS[effort]}</option>)}
					</select>
				</div>
				<div className="grid gap-1.5">
					<span className="text-xs font-medium">Dự phòng</span>
					{backups.map((ref, index) => <div key={JSON.stringify(ref)} className="flex flex-wrap items-center gap-1.5 text-xs">
						<span className="break-all">{ref.provider} / {ref.id}{hidden(ref) && ` · ${OPENROUTER_HIDDEN_SELECTION}`}</span><Capabilities model={details(ref)} />
						{backups.length > 1 && <button type="button" className={buttonClass} disabled={saving}
							aria-label={`Đổi thứ tự dự phòng ${ref.provider} / ${ref.id}`}
							onClick={() => void change(role, { fallbacks: [...backups].reverse() })}>{index === 0 ? "↓" : "↑"}</button>}
						<button type="button" className={buttonClass} disabled={saving} aria-label={`Xóa dự phòng ${ref.provider} / ${ref.id}`}
							onClick={() => void change(role, { fallbacks: backups.filter((other) => !sameAgentModel(other, ref)) })}>Xóa</button>
					</div>)}
					{backups.length < AGENT_ROUTE_FALLBACK_LIMIT && <ModelPairPicker key={backups.length} label={`Dự phòng · ${label}`}
						models={addable} disabled={saving} select={(ref) => { if (ref) void change(role, { fallbacks: [...backups, ref] }); }} />}
				</div>
			</div>;
		})}
	</div>;
}
