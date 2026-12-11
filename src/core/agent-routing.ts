import type { ThinkingLevel } from "@earendil-works/pi-agent-core";
import type { ChatRecord } from "./contracts/chat.ts";
import type { TurnInput } from "./input-events.ts";
import { hasProbeDone, hasUnresolvedQuestion } from "./native-messages.ts";
import {
	STUDY_ROLE_EFFORTS,
	type AgentModelRef, type AgentRoutingRole, type RoutingReasoningEffort, type StudyAgentRole, type StudyMode, type UserSettings,
} from "./settings.ts";

export const AGENT_ROLE_LABELS: Record<AgentRoutingRole | StudyAgentRole, string> = {
	teaching: "Giảng bài",
	probing: "Kiểm tra",
	practice: "Luyện tập",
	background: "Trích xuất & Chạy nền",
	teacher: "Trợ giảng chính",
	verifier: "Kiểm chứng & Chấm bài",
	vision: "Đọc ảnh & Biểu đồ",
	extractor: "Trích xuất Graph",
};

export const ROUTING_REASONING_LABELS: Record<RoutingReasoningEffort, string> = {
	auto: "Tự động (theo chế độ học)",
	off: "Tắt (None)", minimal: "Tối thiểu (Minimal)", low: "Thấp (Low)",
	medium: "Trung bình (Medium)", high: "Cao (High)", xhigh: "Rất cao (XHigh)", max: "Tối đa (Max)",
};

export interface AgentRouteMetadata {
	role: AgentRoutingRole | StudyAgentRole;
	model: AgentModelRef;
	/** Provider-clamped effort sent for this step. */
	reasoningEffort?: ThinkingLevel;
}

export interface ResolvedAgentRoute extends AgentRouteMetadata {
	role: StudyAgentRole;
	studyMode: StudyMode;
	thinkingLevel: ThinkingLevel;
}

export function sessionAgentRole(record: Pick<ChatRecord, "kind" | "messages">, input?: Pick<TurnInput, "type">): Exclude<StudyAgentRole, "background"> {
	if (record.kind === "practice") return "practice";
	if (input?.type === "retry") {
		const prior = record.messages.findLast((message) => message.role === "assistant")?.agentRoute?.role;
		if (prior === "teaching" || prior === "probing") return prior;
	}
	return !hasProbeDone(record.messages) || (!input && hasUnresolvedQuestion(record.messages)) || input?.type === "answer"
		|| input?.type === "plugin-question-answer" || input?.type === "plugin-problem-submission" ? "probing" : "teaching";
}

export function resolveAgentRoute({
	role, studyMode, settings, sessionModelOverride, sessionReasoningOverride,
}: {
	role: StudyAgentRole;
	studyMode: StudyMode;
	settings?: Pick<UserSettings, "studyModels"> | null;
	sessionModelOverride?: AgentModelRef;
	sessionReasoningOverride?: RoutingReasoningEffort;
}): ResolvedAgentRoute | undefined {
	const slot = settings?.studyModels?.[studyMode]?.[role];
	const model = (role === "background" ? undefined : sessionModelOverride)
		?? (slot && { provider: slot.provider, id: slot.model });
	if (!model) return;
	const override = role === "background" ? undefined : sessionReasoningOverride;
	const thinkingLevel = override === "auto" ? STUDY_ROLE_EFFORTS[studyMode][role]
		: override ?? slot?.reasoningEffort ?? STUDY_ROLE_EFFORTS[studyMode][role];
	return { role, model, studyMode, thinkingLevel };
}
