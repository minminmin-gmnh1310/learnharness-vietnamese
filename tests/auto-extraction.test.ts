import assert from "node:assert/strict";
import { setImmediate as tick } from "node:timers/promises";
import { test } from "node:test";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { coverageSlots, practiceReveals } from "../src/core/coverage.ts";
import { resolveSettings } from "../src/core/settings-resolution.ts";
import { parseGraphSettingsBody } from "../src/server/settings-body.ts";
import { shouldAutoExtract, triggerExtraction } from "../src/server/turn-service.ts";
import type { ChatRecord } from "../src/core/contracts/chat.ts";
import type { ChatStore, GraphStore } from "../src/core/ports.ts";
import type { LhMessage } from "../src/core/native-messages.ts";

const prose = (id: string, text = "Một mệnh đề.") => ({ ...fauxAssistantMessage(text), id });
const record = (id: string, messages: LhMessage[], kind?: "practice"): ChatRecord => ({
	id, kind, messages, title: id, createdAt: "2026-01-01", updatedAt: "2026-01-01",
});
const ids = (...messages: LhMessage[]) => new Set(messages.map(({ id }) => id));

test("auto extraction counts uncovered assistant messages and recognizes only new, completed notebook blocks", () => {
	const eight = Array.from({ length: 8 }, (_, index) => prose(`m${index}`));
	const chat = record("threshold", eight);
	assert.equal(shouldAutoExtract(record(chat.id, eight.slice(1)), [], ids(eight[7]!)), false);
	assert.equal(shouldAutoExtract(chat, [], ids(eight[7]!)), true);
	const oneCovered = [{ chatId: chat.id, fp: coverageSlots(eight)[0]!.fp, tokens: 4, foldedAt: "2026-01-01" }];
	assert.equal(shouldAutoExtract(chat, oneCovered, ids(eight[7]!)), false);
	const notebook = prose("note", ":::notebook Bài học\n- Ý chính.\n:::");
	const incomplete = prose("incomplete", ":::notebook Chưa xong\n- Ý chính.");
	assert.equal(shouldAutoExtract(record(chat.id, [notebook]), [], ids(notebook)), false);
	assert.equal(shouldAutoExtract(record(chat.id, [eight[0]!, notebook]), [], ids(notebook)), true);
	assert.equal(shouldAutoExtract(record(chat.id, [notebook, eight[0]!]), [], ids(eight[0]!)), false);
	assert.equal(shouldAutoExtract(record(chat.id, [eight[0]!, incomplete]), [], ids(incomplete)), false);
});

test("a clean Practice conclusion triggers with two slots and exposes only the revealed solution", () => {
	const call = (id: string, tool: string, arguments_: Parameters<typeof fauxToolCall>[1]) => ({
		...fauxAssistantMessage([fauxToolCall(tool, arguments_, { id })], { stopReason: "toolUse" }), id: `msg_${id}`,
	});
	const ack = (id: string, toolName: string, isError = false): LhMessage => ({
		role: "toolResult", id: `ack_${id}`, toolCallId: id, toolName, isError, timestamp: 1, content: [],
	});
	const pose = call("p1", "problem", { modelSolution: "Giải pháp đã công bố." });
	const conclude = call("c1", "conclude", { outcome: "solved" });
	const result = ack("c1", "conclude");
	const older = [prose("m1"), pose, ack("p1", "problem"), conclude];
	assert.equal(shouldAutoExtract(record("practice", [...older, ack("c1", "conclude", true)], "practice"), [], ids(conclude)), false);
	const nextPose = call("p2", "problem", { modelSolution: "Lời giải còn ẩn." });
	const chat = record("practice", [...older, result, nextPose, ack("p2", "problem")], "practice");
	assert.equal(shouldAutoExtract(chat, [], ids(conclude, result)), true);
	assert.equal(shouldAutoExtract(chat, [], ids(nextPose)), false);
	const view = coverageSlots(chat.messages, practiceReveals(chat.messages)).flatMap(({ lines }) => lines).join("\n");
	assert.match(view, /TEACHER \[msg_c1\] Revealed practice solution: Giải pháp đã công bố/);
	assert.doesNotMatch(view, /Lời giải còn ẩn/);
});

test("post-turn work is queued, disabled settings bypass it, and another turn never overlaps a run", async () => {
	const messages = Array.from({ length: 8 }, (_, i) => prose(`m${i}`));
	const chat = record("auto-queue", messages);
	const deps = {
		chatStore: { getChat: () => chat } as unknown as ChatStore,
		graphStore: { readCoverage: () => covered } as unknown as GraphStore,
	};
	let covered: Array<{ chatId: string; fp: string; tokens: number; foldedAt: string }> = [];
	let calls = 0;
	let release!: () => void;
	const pending = new Promise<void>((resolve) => { release = resolve; });
	const extraction = { runExtraction: async (_id: string, options?: { background?: boolean }) => {
		assert.deepEqual(options, { background: true });
		calls++;
		await pending;
		covered = coverageSlots(messages).map(({ fp, tokens }) => ({ chatId: chat.id, fp, tokens, foldedAt: "2026-01-01" }));
		return { nodes: 0 };
	} };
	triggerExtraction(deps, extraction, chat.id, { enabled: () => false, completed: [messages[0]!] });
	await tick();
	assert.equal(calls, 0);
	const enabled = () => true;
	triggerExtraction(deps, extraction, chat.id, { enabled, completed: [messages[0]!] });
	triggerExtraction(deps, extraction, chat.id, { enabled, completed: [messages[1]!] });
	assert.equal(calls, 0, "settling the turn does not run extraction inline");
	await tick();
	assert.equal(calls, 1);
	triggerExtraction(deps, extraction, chat.id, { enabled, completed: [messages[2]!] });
	await tick();
	assert.equal(calls, 1);
	release();
	await tick();
	assert.equal(calls, 1, "the queued check observes the new coverage");
});

test("the settings toggle defaults on and validates a persisted false value", () => {
	assert.equal(resolveSettings({ version: 1 }).graph.autoExtractEnabled, true);
	assert.equal(resolveSettings({ version: 1, graph: { autoExtractEnabled: false } }).graph.autoExtractEnabled, false);
	assert.deepEqual(parseGraphSettingsBody({ autoExtractEnabled: false }), { ok: true, settings: { autoExtractEnabled: false } });
	assert.equal(parseGraphSettingsBody({ autoExtractEnabled: "false" }).ok, false);
});
