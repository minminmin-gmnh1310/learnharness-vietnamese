import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { newUserMessage, type LhMessage } from "../../src/core/native-messages.ts";

export const fixtureReadPath = "C:\\notes\\Bayes.md";
export const oldExcerpt = "Older full derivation ".repeat(180);
export const recentExcerpt = "Recent full derivation ".repeat(180);
export function readHistory(): LhMessage[] {
	return [
		newUserMessage("Đọc phần đầu"),
		{ ...fauxAssistantMessage([fauxToolCall("read", { path: fixtureReadPath, offset: 12, limit: 10 }, { id: "toolu_old" })], { stopReason: "toolUse" }), id: "old-call" },
		{ id: "old-result", role: "toolResult", toolCallId: "toolu_old", toolName: "read", isError: false,
			content: [{ type: "text", text: oldExcerpt + "\n\n[8 more lines in file. Use offset=22 to continue.]" }], details: oldExcerpt, timestamp: 1 },
		newUserMessage("Đọc phần tiếp theo"),
		{ ...fauxAssistantMessage([fauxToolCall("read", { path: fixtureReadPath, offset: 22 }, { id: "toolu_recent" })], { stopReason: "toolUse" }), id: "recent-call" },
		{ id: "recent-result", role: "toolResult", toolCallId: "toolu_recent", toolName: "read", isError: false,
			content: [{ type: "text", text: recentExcerpt }], timestamp: 2 },
		newUserMessage("Áp dụng thế nào?"),
	];
}
