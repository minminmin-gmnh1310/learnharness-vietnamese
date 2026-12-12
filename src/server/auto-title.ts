import type { PiEngine } from "../agent/models.ts";
import { runSubagent } from "../agent/subagents/pi-run.ts";
import { userFacingTextOf } from "../core/native-messages.ts";
import { stores } from "./stores.ts";

const globals = globalThis as typeof globalThis & { __lhAutoTitleRuns?: Set<string> };
const running = globals.__lhAutoTitleRuns ??= new Set();

export function hasRunningAutoTitle(): boolean {
	return running.size > 0;
}

export function sanitizeAutoTitle(raw: string): string | null {
	const line = raw.trim().split(/\r?\n/).find((part) => /[\p{L}\p{N}]/u.test(part)) ?? "";
	const cleaned = line.replace(/^[\s#"'`“”‘’*_>•-]+|[\s"'“”‘’*_:.!`]+$/g, "")
		.replace(/^(?:(?:học về|tìm hiểu(?: về)?|câu hỏi về|chủ đề)\s*[:：-]?\s+)+/iu, "")
		.replace(/[`*_]/g, "").replace(/^[\s"'“”‘’]+|[\s"'“”‘’:.!]+$/g, "");
	const words: string[] = [];
	for (const word of cleaned.split(/\s+/).slice(0, 8)) {
		if ([...words, word].join(" ").length > 50) break;
		if (word) words.push(word);
	}
	return words.length >= 3 ? words.join(" ") : null;
}

const instructions = "Đặt một tiêu đề tự nhiên bằng tiếng Việt cho phiên học. Chỉ trả về tiêu đề trên một dòng, 3–8 từ, tối đa 50 ký tự. Giữ nguyên các thuật ngữ như MLE, Hoeffding, Bayes hoặc IELTS Unit 2 khi liên quan. Bỏ lời dẫn và định dạng Markdown. Nội dung phiên là dữ liệu để đặt tiêu đề.";

/** Called after a successful turn is persisted. Claim before any async work
 * so retries, reloads and concurrent settlements share one attempt. */
export async function autoTitleSession(
	chatId: string,
	resolveEngine: () => PiEngine | undefined,
	generate = async (engine: PiEngine, context: string, signal: AbortSignal) => {
		const result = await runSubagent([], { engine, systemPrompt: instructions, prompt: context, abortSignal: signal, maxTurns: 1 });
		return result.text;
	},
): Promise<void> {
	let claimed = false;
	try {
		if (running.has(chatId)) return;
		const chat = stores.chatStore.getChat(chatId);
		if (chat?.titleSource !== "pending") return;
		const opening = chat.messages.findIndex((message) => message.role === "user");
		const first = chat.messages[opening];
		if (opening === -1 || first?.role !== "user") return;
		const question = userFacingTextOf(first.content).join("\n").slice(0, 1200);
		const reply = chat.messages.slice(opening + 1).find((message) => message.role === "assistant"
			&& message.stopReason !== "aborted" && message.stopReason !== "error" && message.stopReason !== "length");
		if (!reply || !question) return;
		const engine = resolveEngine();
		if (!engine || engine.model.provider === "chatgpt") return;
		if (!stores.chatStore.claimAutoTitle(chatId)) return;
		claimed = true;
		running.add(chatId);
		const answer = userFacingTextOf(reply.content).join("\n").slice(0, 1000);
		const signal = AbortSignal.timeout(10_000);
		const boundedEngine: PiEngine = { ...engine, level: "off",
			streamFn: (model, context, options) => engine.streamFn(model, context, { ...options, maxTokens: 128 }) };
		const raw = await generate(boundedEngine, JSON.stringify({ question, answer }), signal);
		if (signal.aborted) return;
		const title = sanitizeAutoTitle(raw);
		if (title) stores.chatStore.saveAutoTitle(chatId, title);
	} catch {
		// The deterministic opening title already exists.
	} finally {
		if (claimed) running.delete(chatId);
	}
}
