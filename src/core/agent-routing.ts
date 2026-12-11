import type { ThinkingLevel } from "@earendil-works/pi-agent-core";
import type { AgentModelRef, AgentRoutingRole, RoutingReasoningEffort, StudyMode, UserSettings } from "./settings.ts";
import { resolveRoleSpec } from "./settings-resolution.ts";

export const AGENT_ROLE_LABELS: Record<AgentRoutingRole, string> = {
	teacher: "Trợ giảng chính",
	verifier: "Kiểm chứng & Chấm bài",
	vision: "Đọc ảnh & Biểu đồ",
	extractor: "Trích xuất Graph",
	background: "Tác vụ nền nhẹ",
};

export const STUDY_MODE_REASONING: Record<StudyMode, ThinkingLevel> = {
	fast: "low", balanced: "medium", deep: "high",
};

export const ROUTING_REASONING_LABELS: Record<RoutingReasoningEffort, string> = {
	auto: "Tự động (Nhanh: Low · Cân bằng: Medium · Sâu: High)",
	off: "Tắt (None)", minimal: "Tối thiểu (Minimal)", low: "Thấp (Low)",
	medium: "Trung bình (Medium)", high: "Cao (High)", xhigh: "Rất cao (XHigh)", max: "Tối đa (Max)",
};

export interface AgentRouteMetadata {
	role: AgentRoutingRole;
	model: AgentModelRef;
	/** Provider-clamped effort sent for this step. */
	reasoningEffort?: ThinkingLevel;
	/** Mark an explicitly routed Teacher model for the transcript badge. */
	showBadge?: true;
	failover?: { from: AgentModelRef; status: number };
}
export interface ResolvedAgentRoute extends AgentRouteMetadata {
	thinkingLevel?: ThinkingLevel;
}

export function resolveAgentRoute({
	role, studyMode, settings, sessionModelOverride, sessionReasoningOverride, hasVisualInput, legacyWorkload,
}: {
	role: AgentRoutingRole;
	studyMode: StudyMode;
	settings?: UserSettings | null;
	sessionModelOverride?: AgentModelRef;
	sessionReasoningOverride?: RoutingReasoningEffort;
	hasVisualInput?: boolean;
	/** Retain legacy auditor and PDF pins until their new role is configured. */
	legacyWorkload?: "auditor" | "pdfReader";
}): ResolvedAgentRoute | undefined {
	const routing = settings?.agentRouting;
	if (hasVisualInput && routing?.vision?.model) role = "vision";
	const teacherModel = sessionModelOverride ?? routing?.teacher?.model ?? settings?.models?.strong?.model;
	const teacherEffort = routing?.teacher?.reasoningEffort ?? "auto";
	const choice = routing?.[role];
	const legacyExtractor = resolveRoleSpec("extractor", settings ?? null);
	const graph = legacyWorkload === "auditor" ? resolveRoleSpec("auditor", settings ?? null) : legacyExtractor;
	const pdf = legacyWorkload === "pdfReader" ? resolveRoleSpec("pdfReader", settings ?? null) : undefined;
	const explicit = choice?.model;
	let model: AgentModelRef | undefined;
	let effort: RoutingReasoningEffort | undefined;
	switch (role) {
		case "teacher":
			model = teacherModel;
			effort = teacherEffort;
			break;
		case "verifier":
		case "vision":
			model = explicit ?? pdf ?? teacherModel;
			effort = choice?.reasoningEffort ?? (!explicit && pdf ? pdf.thinkingLevel : teacherEffort);
			break;
		case "extractor":
			model = explicit ?? graph;
			effort = choice?.reasoningEffort ?? (!explicit ? graph?.thinkingLevel : undefined);
			break;
		case "background": {
			const extractor = routing?.extractor?.model ?? legacyExtractor;
			model = explicit ?? extractor ?? teacherModel;
			effort = choice?.reasoningEffort ?? (explicit ? undefined : extractor ? routing?.extractor?.reasoningEffort ?? legacyExtractor?.thinkingLevel : teacherEffort);
			break;
		}
	}
	if (!model) return undefined;
	const preference = sessionReasoningOverride ?? effort;
	return { role, model: { provider: model.provider, id: model.id }, thinkingLevel: preference === "auto" ? STUDY_MODE_REASONING[studyMode] : preference };
}
