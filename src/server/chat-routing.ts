import { resolveAgentRoute, sessionAgentRole } from "../core/agent-routing.ts";
import type { ChatRecord } from "../core/contracts/chat.ts";
import type { TurnInput } from "../core/input-events.ts";
import { resolveStudyMode } from "../core/settings-resolution.ts";
import type { UserSettings } from "../core/settings.ts";

export function resolveSessionAgentRoute(record: ChatRecord, input: TurnInput, settings: UserSettings | null) {
	return resolveAgentRoute({
		role: sessionAgentRole(record, input),
		studyMode: resolveStudyMode(record.settings),
		settings,
		sessionModelOverride: record.settings?.model,
		sessionReasoningOverride: record.settings?.thinkingLevel,
	});
}
