import { resolveAgentRoute } from "../core/agent-routing.ts";
import type { ChatRecord } from "../core/contracts/chat.ts";
import type { TurnInput } from "../core/input-events.ts";
import type { LhMessage } from "../core/native-messages.ts";
import { resolveStudyMode } from "../core/settings-resolution.ts";
import type { UserSettings } from "../core/settings.ts";

function imageChannels(value: object | undefined): boolean {
	return !!value && (Array.isArray(value) ? value.length > 0 : Object.values(value).some((items) => Array.isArray(items) && items.length > 0));
}

function messageHasImage(message: LhMessage): boolean {
	return Array.isArray(message.content) && message.content.some((part) => part.type === "image");
}

export function resolveSessionAgentRoute(record: ChatRecord, input: TurnInput, settings: UserSettings | null) {
	const studyMode = resolveStudyMode(record.settings);
	const checking = input.type === "answer" || input.type === "plugin-question-answer" || input.type === "plugin-problem-submission";
	const failedRole = input.type === "retry" ? record.messages.findLast((message) => message.role === "assistant")?.agentRoute?.role : undefined;
	const hasVisualInput = input.type === "answer" ? imageChannels(input.answer.images)
		: "images" in input ? imageChannels(input.images)
		: input.type === "steers" ? input.steers.some(messageHasImage)
		: failedRole === "vision";
	return resolveAgentRoute({
		role: record.kind === "practice" || (studyMode === "deep" && checking) || failedRole === "verifier" ? "verifier" : "teacher",
		studyMode, settings, hasVisualInput,
		sessionModelOverride: record.settings?.model,
		sessionReasoningOverride: record.settings?.thinkingLevel,
	});
}
