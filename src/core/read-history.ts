import type { ToolCall, ToolResultMessage } from "@earendil-works/pi-ai";
import type { LhMessage } from "./native-messages.ts";

/** Pair each stale result with the actual read call that produced it. */
export function staleReadResults(messages: readonly LhMessage[], start: number, cutoff: number): Map<number, ToolResultMessage> {
	const stale = new Map<number, ToolResultMessage>();
	const calls = new Map<string, ToolCall>();
	for (let i = start; i < cutoff; i++) {
		const message = messages[i]!;
		if (message.role === "assistant") {
			if (message.stopReason === "error" || message.stopReason === "aborted" || message.stopReason === "length") continue;
			for (const block of message.content) if (block.type === "toolCall") calls.set(block.id, block);
		}
		if (message.role !== "toolResult") continue;
		const call = calls.get(message.toolCallId);
		calls.delete(message.toolCallId);
		if (call?.name !== "read" || message.toolName !== "read" || message.isError ||
			message.content.length !== 1 || message.content[0]?.type !== "text") continue;
		const text = message.content[0].text;
		const { path, offset, limit } = call.arguments;
		if (text.length <= 2000 || typeof path !== "string" || !path.trim()) continue;
		const line = typeof offset === "number" && Number.isSafeInteger(offset) && offset > 0 ? offset : 1;
		const scope = { offset: line, ...(typeof limit === "number" && Number.isSafeInteger(limit) && limit > 0 ? { limit } : {}) };
		const notice = /\n\n\[Showing lines? (\d+(?:-\d+)?) of \d+[^\r\n]*\](?:\r?\n\r?\n\[Markdown file:|\s*$)/.exec(text);
		const continuation = /\n\n\[\d+ more lines in file\. Use offset=(\d+) to continue\.\](?:\r?\n\r?\n\[Markdown file:|\s*$)/.exec(text);
		const excerpt = text.split(/\r?\n\r?\n\[Markdown file: \d+ lines total/)[0]!;
		const lines = notice?.[1] ?? `${line}-${continuation ? Number(continuation[1]) - 1 : line + excerpt.split("\n").length - 1}`;
		const { id: _id, ...native } = message;
		stale.set(i, { ...native, details: undefined, content: [{
			type: "text",
			text: `[Trích đoạn cũ đã được lược khỏi ngữ cảnh. Có thể gọi read để đọc lại.]\n${JSON.stringify({ path, ...scope, lines })}`,
		}] });
	}
	return stale;
}
