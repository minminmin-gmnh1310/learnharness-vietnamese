"use client";

import { useId, useState } from "react";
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

export function StudyModelFields({
	catalog, cliEnabled, value, onChange, disabled, label,
}: {
	catalog?: ModelCatalogHttpResponse;
	cliEnabled?: boolean;
	value: AgentModelRef;
	onChange: (value: AgentModelRef) => void;
	disabled?: boolean;
	label: string;
}) {
	const id = useId();
	const providerIds = new Set(catalog?.providers.filter((provider) => provider.keyPresent).map(({ id }) => id));
	if (cliEnabled) providerIds.add(CLAUDE_CODE_PROVIDER);
	if (value.provider) providerIds.add(value.provider);
	const entries = [...(catalog?.models ?? []), ...(catalog?.routingModels ?? [])];
	const models = [...new Set(entries.filter(({ provider }) => provider === value.provider).map(({ id }) => id))];
	if (value.id && !models.includes(value.id)) models.unshift(value.id);
	const manual = [GENZSHOP_PROVIDER.id, CLAUDE_CODE_PROVIDER, CUSTOM_PROVIDER.id, "openrouter"].includes(value.provider);
	const providerLabel = (provider: string) => AUTH_PROVIDER_KEYS.find(({ id }) => id === provider)?.label
		?? (provider === CLAUDE_CODE_PROVIDER ? "Claude Code CLI" : provider);
	return <>
		<label className="grid min-w-0 gap-1 text-xs text-muted-foreground">
			Nhà cung cấp
			<select className={field} aria-label={`${label} · Nhà cung cấp`} disabled={disabled} value={value.provider}
				onChange={(event) => {
					const provider = event.currentTarget.value;
					onChange({ provider, id: provider === GENZSHOP_PROVIDER.id ? GENZSHOP_PROVIDER.models[0] : "" });
				}}>
				<option value="">Chọn nhà cung cấp</option>
				{[...providerIds].sort().map((provider) => <option key={provider} value={provider}>{providerLabel(provider)}</option>)}
			</select>
		</label>
		<label className="grid min-w-0 gap-1 text-xs text-muted-foreground">
			Mô hình
			{manual ? <>
				<input className={field} aria-label={`${label} · Mô hình`} value={value.id} list={id}
					placeholder="Chọn hoặc nhập ID chính xác" disabled={disabled}
					onInput={(event) => onChange({ provider: value.provider, id: event.currentTarget.value })} />
				<datalist id={id}>{models.map((id) => <option key={id} value={id} />)}</datalist>
			</> : <select className={field} aria-label={`${label} · Mô hình`} value={value.id} disabled={disabled || !value.provider}
				onChange={(event) => onChange({ provider: value.provider, id: event.currentTarget.value })}>
				<option value="">Chọn mô hình</option>
				{models.map((id) => <option key={id} value={id}>{id}</option>)}
			</select>}
		</label>
	</>;
}

export function StudyModelSettings({
	settings, defaultStudyMode, cliEnabled, save,
}: {
	settings: StudyModelsSettings | undefined;
	defaultStudyMode: StudyMode;
	cliEnabled?: boolean;
	save: (settings: StudyModelsSettings) => Promise<boolean>;
}) {
	const { catalog, failed, refresh } = useModelCatalog();
	const [mode, setMode] = useState(defaultStudyMode);
	const [quick, setQuick] = useState<AgentModelRef>({ provider: "", id: "" });
	const [draft, setDraft] = useState<StudyModelsSettings>({});
	const [saving, setSaving] = useState(false);
	const [saved, setSaved] = useState(false);
	const rows = settings?.[mode];
	const update = (role: StudyAgentRole, provider: string, model: string, reasoningEffort: StudyModelSlot["reasoningEffort"]) => {
		setSaved(false);
		setDraft({ ...draft, [mode]: { ...draft[mode], [role]: { provider, model, reasoningEffort } } });
	};
	const persist = async (next: StudyModelsSettings, role?: StudyAgentRole) => {
		setSaving(true);
		setSaved(false);
		try {
			if (await save(next)) {
				setSaved(true);
				setDraft(role ? { ...draft, [mode]: { ...draft[mode], [role]: undefined } } : {});
			}
		} finally {
			setSaving(false);
		}
	};
	const canSave = (ref: AgentModelRef) => Boolean(ref.provider && ref.id)
		&& (catalog?.models.some(({ provider, id }) => provider === ref.provider && id === ref.id) || isMappedModelId(ref.id));
	return <div className="grid gap-4" data-testid="study-model-settings">
		{failed && <p role="alert" className="text-xs text-error">{MODEL_CATALOG_LOAD_ERROR} <button type="button" className="underline" onClick={refresh}>Tải lại</button></p>}
		<section className="grid gap-2 rounded-lg border bg-muted/30 p-3">
			<h3 className="text-sm font-medium">Áp dụng nhanh 1 model cho cả 3 chế độ</h3>
			<div className="grid items-end gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,2fr)_auto]">
				<StudyModelFields catalog={catalog} cliEnabled={cliEnabled} value={quick} onChange={setQuick} disabled={saving} label="Áp dụng nhanh" />
				<button type="button" className={field} disabled={saving || !canSave(quick)}
					onClick={() => void persist(applyStudyModel(quick))}>Áp dụng cho mọi vai trò</button>
			</div>
		</section>
		<div role="group" aria-label="Chế độ học" className="flex flex-wrap gap-1">
			{STUDY_MODES.map((value) => <button key={value} type="button" aria-pressed={value === mode} disabled={saving}
				className={`rounded-md border px-3 py-1.5 text-xs ${value === mode ? "bg-accent text-accent-foreground" : "text-muted-foreground"}`}
				onClick={() => setMode(value)}>{STUDY_MODE_LABELS[value]}</button>)}
		</div>
		{STUDY_AGENT_ROLES.map((role) => {
			const slot = draft[mode]?.[role] ?? rows?.[role];
			const label = AGENT_ROLE_LABELS[role];
			const ref = { provider: slot?.provider ?? "", id: slot?.model ?? "" };
			const effort = slot?.reasoningEffort ?? STUDY_ROLE_EFFORTS[mode][role];
			const chosen = catalog?.models.find(({ provider, id }) => provider === ref.provider && id === ref.id);
			const dirty = Boolean(draft[mode]?.[role]);
			return <section key={role} data-testid={`study-role-${role}`} className="grid gap-2 rounded-lg border p-3">
				<div className="flex flex-wrap items-center justify-between gap-1">
					<div><h3 className="text-sm font-medium">{label}</h3><p className="text-xs text-muted-foreground">{ROLE_DESCRIPTION[role]}</p></div>
					{role === "background" && <><ChatGPTBackgroundAccess provider={rows?.[role]?.provider} /><NativeSubscriptionBackgroundAccess provider={rows?.[role]?.provider} /></>}
				</div>
				<div className="grid items-end gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,2fr)_minmax(0,1fr)_auto]">
					<StudyModelFields catalog={catalog} cliEnabled={cliEnabled} value={ref} label={label} disabled={saving}
						onChange={({ provider, id }) => update(role, provider, id, effort)} />
					<label className="grid gap-1 text-xs text-muted-foreground">
						Suy luận
						<select className={field} value={effort} aria-label={`${label} · Suy luận`} disabled={saving}
							onChange={(event) => update(role, ref.provider, ref.id, event.currentTarget.value as typeof effort)}>
							{ROUTING_REASONING_EFFORTS.filter((value) => value !== "auto").map((value) => <option key={value} value={value}>{ROUTING_REASONING_LABELS[value]}</option>)}
						</select>
					</label>
					<button type="button" className={field} aria-label={`Lưu ${label}`} disabled={saving || !dirty || !canSave(ref)}
						onClick={() => void persist({ ...settings, [mode]: { ...rows, [role]: { provider: ref.provider, model: ref.id, reasoningEffort: effort } } }, role)}>Lưu</button>
				</div>
				{chosen && !chosen.reasoning && <p className="text-xs text-muted-foreground">Mô hình này không hỗ trợ điều chỉnh mức suy luận.</p>}
			</section>;
		})}
		{saved && <p role="status" className="text-xs text-muted-foreground">Đã lưu cấu hình mô hình.</p>}
	</div>;
}
