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
	const routing = settings.agentRouting;
	async function change(role: AgentRoutingRole, patch: AgentRouteSettings) {
		setSaving(true);
		try { await save({ ...routing, [role]: { ...routing?.[role], ...patch } }); }
		finally { setSaving(false); }
	}
	return <div className="divide-y divide-border">
		{AGENT_ROUTING_ROLES.map((role) => {
			const label = AGENT_ROLE_LABELS[role];
			const row = routing?.[role];
			const candidates = catalog?.models.filter((model) => role !== "vision" || model.input.includes("image")) ?? [];
			const previousGraph = role === "extractor" && !row?.model
				? resolveAgentRoute({ role, studyMode: "balanced", settings })?.model : undefined;
			return <div key={role} className="grid gap-2 px-3 py-2.5">
				<div>
					<div className="text-sm font-medium">{label}</div>
					<p className="text-xs text-muted-foreground">{descriptions[role]}</p>
				</div>
				<div className="grid grid-cols-[minmax(0,2fr)_minmax(0,1fr)] gap-2">
					<select className={fieldClass} aria-label={`Mô hình · ${label}`} disabled={saving} value={row?.model ?? ""}
						onChange={(event) => void change(role, { model: event.currentTarget.value || undefined })}>
						<option value="">{previousGraph ? `Mặc định (${previousGraph.id})` : role === "extractor" ? "Mặc định (cấu hình Graph hiện tại)" : "Mặc định (theo Trợ giảng)"}</option>
						{row?.model && !candidates.some(({ provider, id }) => `${provider}:${id}` === row.model) &&
							<option value={row.model}>{row.model}</option>}
						{candidates.map(({ provider, id }) => <option key={`${provider}:${id}`} value={`${provider}:${id}`}>{provider} · {id}</option>)}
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
