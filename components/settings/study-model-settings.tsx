"use client";

import { useState } from "react";
import {
	AGENT_ROLE_LABELS, AUTH_PROVIDER_KEYS, CLAUDE_CODE_PROVIDER, CUSTOM_PROVIDER, GENZSHOP_PROVIDER,
	ROUTING_REASONING_LABELS, ROUTING_REASONING_EFFORTS, STUDY_AGENT_ROLES, STUDY_MODES,
	STUDY_ROLE_EFFORTS, applyStudyModel, isMappedModelId,
	type AgentModelRef, type ModelCatalogHttpResponse, type StudyAgentRole, type StudyMode, type StudyModelSlot, type StudyModelsSettings,
} from "@/src/core";
import { MODEL_CATALOG_LOAD_ERROR, useModelCatalog } from "@/components/model-catalog";
import { STUDY_MODE_LABELS } from "@/components/study-mode-control";
import { ChatGPTBackgroundAccess } from "./chatgpt-connection";
import { NativeSubscriptionBackgroundAccess } from "./subscription-connections";

const ROLE_DESCRIPTION: Record<StudyAgentRole, string> = {
	teaching: "Lập kế hoạch, giảng bài, giải thích và ghi vào vở.",
	probing: "Chẩn đoán kiến thức, đặt câu hỏi và chấm quiz tương tác.",
	practice: "Ra bài, chấm bài và ôn lại từ Sổ lỗi.",
	background: "Trích xuất và liên kết Graph, phân tích lỗi, tóm tắt phiên.",
};

const field = "w-full min-w-0 rounded-md border border-border bg-background px-2 py-1.5 text-xs disabled:opacity-50";
const modelEntries = (catalog?: ModelCatalogHttpResponse) => [...(catalog?.models ?? []), ...(catalog?.routingModels ?? [])];
type ModelChange = "provider" | "model" | "manual";

export function StudyModelFields({
	catalog, cliEnabled, value, onChange, disabled, label,
}: {
	catalog?: ModelCatalogHttpResponse;
	cliEnabled?: boolean;
	value: AgentModelRef;
	onChange: (value: AgentModelRef, change: ModelChange) => void;
	disabled?: boolean;
	label: string;
}) {
	const providerIds = new Set(catalog?.providers.filter((provider) => provider.keyPresent).map(({ id }) => id));
	if (cliEnabled) providerIds.add(CLAUDE_CODE_PROVIDER);
	if (value.provider) providerIds.add(value.provider);
	const entries = modelEntries(catalog);
	const models = [...new Set(entries.filter(({ provider }) => provider === value.provider).map(({ id }) => id))];
	const manual = [GENZSHOP_PROVIDER.id, CLAUDE_CODE_PROVIDER, CUSTOM_PROVIDER.id, "openrouter"].includes(value.provider);
	const providerLabel = (provider: string) => AUTH_PROVIDER_KEYS.find(({ id }) => id === provider)?.label
		?? (provider === CLAUDE_CODE_PROVIDER ? "Claude Code CLI" : provider);
	return <>
		<label className="grid min-w-0 gap-1 text-xs text-muted-foreground">
			Nhà cung cấp
			<select className={field} aria-label={`${label} · Nhà cung cấp`} disabled={disabled} value={value.provider}
				onChange={(event) => {
					const provider = event.currentTarget.value;
					const first = entries.find(entry => entry.provider === provider)?.id;
					const preferred = catalog?.defaults?.model;
					const id = preferred?.provider === provider && entries.some(entry => entry.provider === provider && entry.id === preferred.id)
						? preferred.id : first ?? (provider === GENZSHOP_PROVIDER.id ? GENZSHOP_PROVIDER.models[0] : "");
					onChange({ provider, id }, "provider");
				}}>
				<option value="" disabled>Chọn nhà cung cấp</option>
				{[...providerIds].sort().map((provider) => <option key={provider} value={provider}>{providerLabel(provider)}</option>)}
			</select>
		</label>
		<label className="grid min-w-0 gap-1 text-xs text-muted-foreground">
			Mô hình
			{(!manual || models.length > 0) && <select className={field}
				aria-label={`${label} · ${manual ? "Mô hình trong danh mục" : "Mô hình"}`}
				value={manual && !models.includes(value.id) ? "" : value.id} disabled={disabled || !value.provider}
				onChange={(event) => onChange({ provider: value.provider, id: event.currentTarget.value }, "model")}>
				<option value="" disabled>Chọn mô hình</option>
				{!manual && value.id && !models.includes(value.id) && <option value={value.id}>{value.id}</option>}
				{models.map((id) => <option key={id} value={id}>{id}</option>)}
			</select>}
			{manual && <input className={field} aria-label={`${label} · Mô hình`} value={value.id}
					placeholder="Chọn hoặc nhập ID chính xác" disabled={disabled}
					onInput={(event) => onChange({ provider: value.provider, id: event.currentTarget.value }, "manual")} />}
		</label>
	</>;
}

export function StudyModelSettings({
	settings, defaultStudyMode, cliEnabled, save,
}: {
	settings: StudyModelsSettings | undefined;
	defaultStudyMode: StudyMode;
	cliEnabled?: boolean;
	save: (change: (current: StudyModelsSettings) => StudyModelsSettings) => Promise<boolean>;
}) {
	const { catalog, failed, refresh } = useModelCatalog();
	const [mode, setMode] = useState(defaultStudyMode);
	const [quick, setQuick] = useState<AgentModelRef>({ provider: "", id: "" });
	const [quickPreview, setQuickPreview] = useState<StudyModelsSettings>();
	const [draft, setDraft] = useState<StudyModelsSettings>({});
	const [saving, setSaving] = useState(false);
	const [saved, setSaved] = useState(false);
	const rows = settings?.[mode];
	const update = (role: StudyAgentRole, slot: StudyModelSlot) => {
		setSaved(false);
		setDraft(current => ({ ...current, [mode]: { ...current[mode], [role]: slot } }));
	};
	const persist = async (change: Parameters<typeof save>[0], role?: StudyAgentRole) => {
		setSaving(true);
		setSaved(false);
		try {
			if (await save(change)) {
				setSaved(true);
				setDraft(current => role ? { ...current, [mode]: { ...current[mode], [role]: undefined } } : {});
			}
		} finally {
			setSaving(false);
		}
	};
	const entries = modelEntries(catalog);
	const findModel = (ref: AgentModelRef) => entries.find(({ provider, id }) => provider === ref.provider && id === ref.id);
	const canSave = (ref: AgentModelRef) => Boolean(ref.provider && ref.id) && (Boolean(findModel(ref)) || isMappedModelId(ref.id));
	const persistRole = (role: StudyAgentRole, slot: StudyModelSlot) => persist(current => ({ ...current, [mode]: { ...current[mode], [role]: slot } }), role);
	return <div className="grid gap-4" data-testid="study-model-settings">
		{failed && <p role="alert" className="text-xs text-error">{MODEL_CATALOG_LOAD_ERROR} <button type="button" className="underline" onClick={refresh}>Tải lại</button></p>}
		<section className="grid gap-2 rounded-lg border bg-muted/30 p-3">
			<h3 className="text-sm font-medium">Áp dụng nhanh 1 model cho cả 3 chế độ</h3>
			<div className="grid items-end gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,2fr)_auto]">
				<StudyModelFields catalog={catalog} cliEnabled={cliEnabled} value={quick} onChange={setQuick} disabled={saving} label="Áp dụng nhanh" />
				<button type="button" className={field} disabled={saving || !canSave(quick)}
					onClick={() => {
						const matrix = applyStudyModel(quick);
						setQuickPreview(matrix);
						void persist(() => matrix).finally(() => setQuickPreview(undefined));
					}}>Áp dụng cho mọi vai trò</button>
			</div>
		</section>
		<div role="group" aria-label="Chế độ học" className="flex flex-wrap gap-1">
			{STUDY_MODES.map((value) => <button key={value} type="button" aria-pressed={value === mode}
				className={`rounded-md border px-3 py-1.5 text-xs ${value === mode ? "bg-accent text-accent-foreground" : "text-muted-foreground"}`}
				onClick={() => setMode(value)}>{STUDY_MODE_LABELS[value]}</button>)}
		</div>
		{STUDY_AGENT_ROLES.map((role) => {
			const slot = quickPreview?.[mode]?.[role] ?? draft[mode]?.[role] ?? rows?.[role];
			const label = AGENT_ROLE_LABELS[role];
			const ref = { provider: slot?.provider ?? "", id: slot?.model ?? "" };
			const effort = slot?.reasoningEffort ?? STUDY_ROLE_EFFORTS[mode][role];
			const chosen = findModel(ref);
			const dirty = Boolean(draft[mode]?.[role]);
			const valid = canSave(ref) || Boolean(ref.id && rows?.[role]?.provider === ref.provider && rows[role]?.model === ref.id);
			return <section key={role} data-testid={`study-role-${role}`} className="grid gap-2 rounded-lg border p-3">
				<div className="flex flex-wrap items-center justify-between gap-1">
					<div><h3 className="text-sm font-medium">{label}</h3><p className="text-xs text-muted-foreground">{ROLE_DESCRIPTION[role]}</p></div>
					{role === "background" && <><ChatGPTBackgroundAccess provider={rows?.[role]?.provider} /><NativeSubscriptionBackgroundAccess provider={rows?.[role]?.provider} /></>}
				</div>
				<form className="grid items-end gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,2fr)_minmax(9rem,1.25fr)_auto]"
					onSubmit={(event) => {
						event.preventDefault();
						if (!saving && dirty && valid && slot) void persistRole(role, slot);
					}}>
					<StudyModelFields catalog={catalog} cliEnabled={cliEnabled} value={ref} label={label} disabled={saving}
						onChange={(model, change) => {
							const defaultEffort = STUDY_ROLE_EFFORTS[mode][role];
							const supported = findModel(model)?.supportedLevels ?? [];
							const preferred = change === "provider" ? defaultEffort : effort;
							const reasoningEffort = supported.length && !supported.includes(preferred) ? supported[0]! : preferred;
							const next = { provider: model.provider, model: model.id, reasoningEffort };
							update(role, next);
							if (change !== "manual" && canSave(model)) void persistRole(role, next);
						}} />
					<label className="grid gap-1 text-xs text-muted-foreground">
						Suy luận
						<select className={field} value={effort} aria-label={`${label} · Suy luận`} disabled={saving}
							onChange={(event) => {
								const next = { provider: ref.provider, model: ref.id, reasoningEffort: event.currentTarget.value as typeof effort };
								update(role, next);
								if (valid && (!dirty || rows?.[role]?.model === ref.id && rows[role]?.provider === ref.provider)) void persistRole(role, next);
							}}>
							{ROUTING_REASONING_EFFORTS.filter((value) => value !== "auto").map((value) => <option key={value} value={value}>{ROUTING_REASONING_LABELS[value]}</option>)}
						</select>
					</label>
					<button type="submit" className={field} aria-label={`Lưu ${label}`} disabled={saving || !dirty || !valid}>Lưu</button>
				</form>
				{chosen && !chosen.reasoning && <p className="text-xs text-muted-foreground">Mô hình này không hỗ trợ điều chỉnh mức suy luận.</p>}
			</section>;
		})}
		<div role="status" className="text-xs text-muted-foreground">{saving ? "Đang lưu…" : saved ? "Đã lưu cấu hình mô hình." : ""}</div>
	</div>;
}
