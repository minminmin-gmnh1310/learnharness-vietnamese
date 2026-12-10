"use client";

import { useEffect, useState } from "react";
import { useModelCatalog } from "@/components/model-catalog";
import {
	AGENT_ROLE_LABELS, AGENT_ROUTING_ROLES, AGENT_ROUTE_FALLBACK_LIMIT, ROUTING_REASONING_EFFORTS, isRoutingReasoningEffort, resolveAgentRoute, sameAgentModel,
	type AgentModelRef, type AgentRecommendationStrategy, type AgentRouteSettings, type AgentRoutingRole, type AgentRoutingSettings, type RoutingReasoningEffort, type UserSettings,
	OPENROUTER_CATALOG_TTL, recommendAgentRoutes, type OpenRouterFreeCatalog, type OpenRouterFreeModel,
} from "@/src/core";

const descriptions: Record<AgentRoutingRole, string> = {
	teacher: "Khảo sát kiến thức, lập kế hoạch, giảng bài và ghi vào vở.",
	verifier: "Luyện tập, chấm bài và kiểm tra câu trả lời ở chế độ Học sâu.",
	vision: "Đọc ảnh đính kèm, biểu đồ và trang PDF.",
	extractor: "Trích xuất, kiểm tra và liên kết kiến thức theo môn học.",
	background: "Quét Sổ lỗi và tóm tắt phiên học.",
};

const effortLabels: Record<RoutingReasoningEffort, string> = {
	auto: "Tự động theo chế độ học", off: "Tắt", minimal: "Tối thiểu", low: "Thấp",
	medium: "Trung bình", high: "Cao", xhigh: "Rất cao", max: "Tối đa",
};

const fieldClass = "min-w-0 rounded-md border border-border bg-background px-2 py-1.5 text-xs";
const buttonClass = "rounded-md border border-border px-2 py-1 text-xs disabled:opacity-50";
const freeCatalogUrl = "/api/openrouter/free-models";

function ModelPairPicker({ label, models, selected, disabled, select }: {
	label: string;
	models: AgentModelRef[];
	selected?: AgentModelRef;
	disabled: boolean;
	select: (value?: AgentModelRef) => void;
}) {
	const [draft, setDraft] = useState<string>();
	const provider = draft ?? selected?.provider ?? "";
	const modelId = provider === selected?.provider ? selected.id : "";
	const providers = [...new Set([...models.map((model) => model.provider), ...(selected ? [selected.provider] : [])])];
	const ids = models.filter((model) => model.provider === provider).map(({ id }) => id);
	return <div className="grid min-w-0 gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
		<select className={fieldClass} aria-label={`Nhà cung cấp · ${label}`} value={provider} disabled={disabled}
			onChange={(event) => {
				const value = event.currentTarget.value;
				setDraft(value || undefined);
				if (!value && selected) select();
			}}>
			<option value="">{selected ? "Bỏ chọn nhà cung cấp" : "Chọn nhà cung cấp"}</option>
			{providers.map((id) => <option key={id} value={id}>{id}</option>)}
		</select>
		<select className={fieldClass} aria-label={`Mô hình · ${label}`} value={modelId} disabled={disabled || !provider}
			onChange={(event) => {
				const id = event.currentTarget.value;
				if (ids.includes(id)) select({ provider, id });
			}}>
			<option value="" disabled>Chọn mô hình</option>
			{modelId && !ids.includes(modelId) && <option value={modelId}>{modelId}</option>}
			{ids.map((id) => <option key={id} value={id}>{id}</option>)}
		</select>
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
	const { catalog } = useModelCatalog();
	const [saving, setSaving] = useState(false);
	const [refreshing, setRefreshing] = useState(false);
	const [freeCatalog, setFreeCatalog] = useState<OpenRouterFreeCatalog>();
	const [catalogNotice, setCatalogNotice] = useState("");
	const [providerDrafts, setProviderDrafts] = useState<Partial<Record<AgentRoutingRole, string>>>({});
	const routing = settings.agentRouting;
	const strategy = routing?.strategy ?? "free_first";
	const freeModels = new Map(freeCatalog?.models.map((model) => [model.id, model]));
	const routeModels = [
		...(catalog?.models ?? []).filter(({ provider, id }) => provider !== "openrouter" || !freeModels.has(id))
			.map(({ provider, id, input }) => ({ provider, id, vision: input.includes("image") })),
		...[...freeModels.values()].map((model) => ({ provider: "openrouter", id: model.id, vision: model.supportsVision })),
	];
	const fresh = freeCatalog?.fetchedAt != null && Date.now() - freeCatalog.fetchedAt < OPENROUTER_CATALOG_TTL;
	const details = (ref?: AgentModelRef) => ref?.provider === "openrouter" ? freeModels.get(ref.id) : undefined;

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
		const saved = await saveRouting({ ...routing, [role]: { ...routing?.[role], ...patch } });
		if (saved && Object.hasOwn(patch, "model")) setProviderDrafts((drafts) => ({ ...drafts, [role]: undefined }));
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
				<ModelPairPicker key={JSON.stringify(routing?.baseline)} label="Baseline" models={routeModels} selected={routing?.baseline}
					disabled={saving} select={(baseline) => void saveRouting({ ...routing, baseline })} />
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
						if (freeCatalog) void saveRouting(recommendAgentRoutes(freeCatalog, routing ?? {}, strategy));
					}}>Tự gợi ý theo vai trò</button>
			</div>
			<label className="flex items-center gap-2 text-xs">
				<input type="checkbox" checked={routing?.allowPaidBaselineFallback === true} disabled={saving}
					onChange={(event) => void saveRouting({ ...routing, allowPaidBaselineFallback: event.currentTarget.checked })} />
				Cho phép dự phòng sang Baseline trả phí khi hết model miễn phí
			</label>
		</div>
		{AGENT_ROUTING_ROLES.map((role) => {
			const label = AGENT_ROLE_LABELS[role];
			const row = routing?.[role];
			const candidates = routeModels.filter((model) => role !== "vision" || model.vision);
			const backups = row?.fallbacks ?? [];
			const addable = candidates.filter((ref) => !sameAgentModel(ref, row?.model) && !backups.some((other) => sameAgentModel(ref, other)));
			const inherited = !row?.model
				? resolveAgentRoute({ role, studyMode: "balanced", settings })?.model : undefined;
			const provider = providerDrafts[role] ?? row?.model?.provider ?? "";
			const modelId = provider === row?.model?.provider ? row.model.id : "";
			const providers = [...new Set([...candidates.map((model) => model.provider), ...(row?.model ? [row.model.provider] : [])])];
			const models = candidates.filter((model) => model.provider === provider);
			return <div key={role} className="grid gap-2 px-3 py-2.5">
				<div>
					<div className="text-sm font-medium">{label}</div>
					<p className="text-xs text-muted-foreground">{descriptions[role]}</p>
					{inherited && !provider && <p className="break-all text-xs text-muted-foreground">Mặc định · {inherited.provider} / {inherited.id}</p>}
					<Capabilities model={details(row?.model)} />
					{fresh && row?.model?.provider === "openrouter" && row.model.id.endsWith(":free") && !details(row.model) &&
						<span className="block text-xs text-amber-700 dark:text-amber-400">
							Mô hình không còn trên OpenRouter{(backups.some((ref) => ref.id.endsWith(":free") && details(ref)) ||
								(routing?.allowPaidBaselineFallback && routing.baseline)) ? ", đang ưu tiên dự phòng" : ""}.
						</span>}
				</div>
				<div className="grid gap-1.5">
					<span className="text-xs font-medium">Dự phòng</span>
					{backups.map((ref, index) => <div key={JSON.stringify(ref)} className="flex flex-wrap items-center gap-1.5 text-xs">
						<span className="break-all">{ref.provider} / {ref.id}</span><Capabilities model={details(ref)} />
						{backups.length > 1 && <button type="button" className={buttonClass} disabled={saving}
							aria-label={`Đổi thứ tự dự phòng ${ref.provider} / ${ref.id}`}
							onClick={() => void change(role, { fallbacks: [...backups].reverse() })}>{index === 0 ? "↓" : "↑"}</button>}
						<button type="button" className={buttonClass} disabled={saving} aria-label={`Xóa dự phòng ${ref.provider} / ${ref.id}`}
							onClick={() => void change(role, { fallbacks: backups.filter((other) => !sameAgentModel(other, ref)) })}>Xóa</button>
					</div>)}
					{backups.length < AGENT_ROUTE_FALLBACK_LIMIT && <ModelPairPicker key={backups.length} label={`Dự phòng · ${label}`}
						models={addable} disabled={saving} select={(ref) => { if (ref) void change(role, { fallbacks: [...backups, ref] }); }} />}
				</div>
				<div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,2fr)_minmax(0,1fr)]">
					<select className={fieldClass} aria-label={`Nhà cung cấp · ${label}`} disabled={saving} value={provider}
						onChange={(event) => {
							const next = event.currentTarget.value;
							if (!next && row?.model) void change(role, { model: undefined });
							else setProviderDrafts((drafts) => ({ ...drafts, [role]: next || undefined }));
						}}>
						<option value="">Nhà cung cấp mặc định</option>
						{providers.map((id) => <option key={id} value={id}>{id}</option>)}
					</select>
					<select className={fieldClass} aria-label={`Mô hình · ${label}`} disabled={saving || !provider} value={modelId}
						onChange={(event) => {
							const id = event.currentTarget.value;
							if (models.some((model) => model.id === id)) void change(role, { model: { provider, id } });
						}}>
						<option value="" disabled>{provider ? "Chọn mô hình" : "Mô hình mặc định"}</option>
						{modelId && !models.some((model) => model.id === modelId) && <option value={modelId}>{modelId}</option>}
						{models.map(({ id }) => <option key={id} value={id}>{id}</option>)}
					</select>
					<select className={fieldClass} aria-label={`Mức suy luận · ${label}`} disabled={saving} value={row?.reasoningEffort ?? ""}
						onChange={(event) => {
							const value = event.currentTarget.value;
							void change(role, { reasoningEffort: isRoutingReasoningEffort(value) ? value : undefined });
						}}>
						<option value="">Mặc định</option>
						{ROUTING_REASONING_EFFORTS.map((effort) => <option key={effort} value={effort}>{effortLabels[effort]}</option>)}
					</select>
				</div>
			</div>;
		})}
	</div>;
}
