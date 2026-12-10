"use client";

import { useState } from "react";
import { useModelCatalog } from "@/components/model-catalog";
import {
	AGENT_ROLE_LABELS, AGENT_ROUTING_ROLES, ROUTING_REASONING_EFFORTS, isRoutingReasoningEffort, resolveAgentRoute,
	type AgentRouteSettings, type AgentRoutingRole, type AgentRoutingSettings, type RoutingReasoningEffort, type UserSettings,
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

export function AgentRoutingSettingsPanel({ settings, save }: {
	settings: UserSettings;
	save: (next: AgentRoutingSettings) => Promise<boolean>;
}) {
	const { catalog } = useModelCatalog();
	const [saving, setSaving] = useState(false);
	const [providerDrafts, setProviderDrafts] = useState<Partial<Record<AgentRoutingRole, string>>>({});
	const routing = settings.agentRouting;
	async function change(role: AgentRoutingRole, patch: AgentRouteSettings) {
		setSaving(true);
		try {
			const saved = await save({ ...routing, [role]: { ...routing?.[role], ...patch } });
			if (saved && Object.hasOwn(patch, "model")) setProviderDrafts((drafts) => ({ ...drafts, [role]: undefined }));
		}
		finally { setSaving(false); }
	}
	return <div className="divide-y divide-border">
		{AGENT_ROUTING_ROLES.map((role) => {
			const label = AGENT_ROLE_LABELS[role];
			const row = routing?.[role];
			const candidates = catalog?.models.filter((model) => role !== "vision" || model.input.includes("image")) ?? [];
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
