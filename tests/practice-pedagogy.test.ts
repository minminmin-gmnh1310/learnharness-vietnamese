import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { createFauxCore, type ToolCall } from "@earendil-works/pi-ai";
import { Value } from "typebox/value";
import type { ChatSettings } from "../src/core/contracts/chat.ts";
import type { LhMessage } from "../src/core/native-messages.ts";
import type { ProblemInput } from "../src/agent/tools/practice.ts";

const scratch = fs.mkdtempDisposableSync(path.join(os.tmpdir(), "lh-pedagogy-"));
after(() => scratch.remove());
process.env.LH_DATA_DIR = path.join(scratch.path, "data");
process.env.LH_AUTH_FILE = path.join(scratch.path, "auth.json");
const { problemInputObject, problemTool, concludeTool, createPracticeGate } = await import("../src/agent/tools/practice.ts");
const { projectView } = await import("../src/core/view.ts");
const { nextPracticeStage, practicePedagogyState } = await import("../src/core/practice-pedagogy.ts");
const { composeInstructions, createPracticeAgent } = await import("../src/agent/teacher-agent.ts");
const { stores } = await import("../src/server/stores.ts");
const { PUT } = await import("../app/api/chats/[id]/settings/route.ts");
const { POST } = await import("../app/api/chats/route.ts");

const pose: ProblemInput = {
	statement: "A test detects 9 in 10 cases. Find the chance of a true diagnosis after a positive result.",
	mode: "discrimination", modelSolution: "Compute the posterior with Bayes' theorem.",
	patternTag: "bayes_posterior", questionFormat: "compute", scaffoldLevel: 30, transferLevel: 3,
};
const solve = { outcome: "solved" as const, verdict: "Derived independently.", rung: null, missClass: null, retest: false };

test("teacher and practice prompts require fresh variants with mode and Transfer scaling", () => {
	for (const agent of ["teacher", "practice"] as const) {
		const fast = composeInstructions(agent, undefined, "fast");
		assert.match(fast, /never re-ask the same question, numbers, or sentence/i);
		assert.match(fast, /fresh numbers or surface wording and the same structure/);
		assert.match(fast, /higher Transfer levels, add a small structural twist/);
		assert.match(fast, /quiz_batch/);
		for (const mode of ["balanced", "deep"] as const) {
			assert.match(composeInstructions(agent, undefined, mode), /fresh numbers or context and a mild structural twist/);
		}
	}
});

function toolPair(name: string, id: string, args: ToolCall["arguments"], isError = false): LhMessage[] {
	return [
		{ id: `a_${id}`, role: "assistant", api: "faux", provider: "fixture", model: "fixture", timestamp: 1, stopReason: "toolUse",
			usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
			content: [{ type: "toolCall", id, name, arguments: args }] },
		{ id: `r_${id}`, role: "toolResult", toolCallId: id, toolName: name, timestamp: 2, content: [], details: null, isError },
	];
}

function context(messages: LhMessage[] = [], settings?: ChatSettings, mistakeIds?: string[]) {
	return { chatId: "test", chatStore: { getChat: () => ({ messages, kind: "practice", settings, mistakeIds }) } };
}

test("native tool accepts optional metadata and only exposes it on a completed conclusion", async () => {
	const legacy = { statement: pose.statement, mode: pose.mode, modelSolution: pose.modelSolution };
	assert.equal(Value.Check(problemInputObject, legacy), true);
	assert.equal(Value.Check(problemInputObject, pose), true);
	assert.equal(Value.Check(problemInputObject, { ...pose, scaffoldLevel: 50, transferLevel: 7 }), false);
	const result = await problemTool(createPracticeGate(context())).execute("new", pose);
	assert.equal(result.isError, undefined);
	assert.doesNotMatch(JSON.stringify(result), /bayes_posterior|transferLevel/);

	const posed = toolPair("problem", "pose_1", pose);
	const incomplete = toolPair("conclude", "finish", solve, true);
	const privateView = projectView([...posed, ...incomplete]).flatMap((message) => message.parts);
	assert.doesNotMatch(JSON.stringify(privateView), /patternTag|questionFormat|scaffoldLevel|transferLevel/);
	const view = projectView([...posed, ...toolPair("conclude", "finish", solve)]).flatMap((message) => message.parts);
	assert.equal((view.find(({ type }) => type === "tool-conclude")?.problemInput as ProblemInput).patternTag, pose.patternTag);
	assert.equal((view.find(({ type }) => type === "tool-problem")?.input as ProblemInput).patternTag, undefined);
});

test("all study modes compose different fade paces and the correct transfer ceilings", () => {
	for (const agent of ["teacher", "practice"] as const) {
		const fast = composeInstructions(agent, undefined, "fast");
		const balanced = composeInstructions(agent, undefined, "balanced");
		const deep = composeInstructions(agent, undefined, "deep");
		assert.match(fast, /one concise analogous worked example \(100%\).*30%\/0% exam-style drills/);
		assert.match(fast, /Transfer range: Levels 1–3/);
		assert.doesNotMatch(fast, /Level 4 —/);
		assert.match(balanced, /100% → 70% → 30% → 0%/);
		assert.match(balanced, /require at least one Level 4 analysis question/);
		assert.match(balanced, /Transfer range: Levels 1–4/);
		assert.doesNotMatch(balanced, /Level 5 —/);
		assert.match(deep, /familiarity, start at 70% or 30%.*0% unaided checkpoint/);
		assert.match(deep, /Level 5 implementation.*Level 6 generalization/);
		assert.match(deep, /Transfer range: Levels 1–6/);
	}
	assert.doesNotMatch(composeInstructions("prober", undefined, "deep"), /Scaffolding fade and transfer ladder/);
});

test("practice injects acknowledged history and rejects repeats only in interleaved multi-pattern sessions", async () => {
	const alternate = { ...pose, patternTag: "likelihood", questionFormat: "what_if" as const, transferLevel: 2 as const };
	const history = [
		...toolPair("problem", "a", alternate), ...toolPair("conclude", "a_end", solve),
		...toolPair("problem", "b", pose), ...toolPair("conclude", "b_end", solve),
		...toolPair("problem", "refused", { ...pose, patternTag: "never_accepted" }, true),
	];
	const faux = createFauxCore({});
	const engine = { model: faux.getModel(), streamFn: faux.streamSimple };
	const active = context(history, { studyMode: "balanced" });
	const agent = createPracticeAgent(active, { engine });
	const prompt = agent.state.systemPrompt;
	assert.match(prompt, /Xen kẽ dạng bài: ON/);
	assert.match(prompt, /Next required questionFormat: condition_trap/);
	assert.match(prompt, /"recentConcluded".*"patternTag":"bayes_posterior"/);
	assert.match(prompt, /"nextByPattern".*"patternTag":"bayes_posterior","transferLevel":4,"scaffoldLevel":0/);
	assert.doesNotMatch(prompt, /never_accepted|Compute the posterior with/);
	const gate = createPracticeGate(active);
	const tool = problemTool(gate);
	assert.equal((await tool.execute("repeat", pose)).isError, true);
	assert.equal((await tool.execute("wrong_format", alternate)).isError, true);
	assert.equal((await tool.execute("spoiler", { ...alternate, statement: "Use likelihood here.", questionFormat: "condition_trap" })).isError, true);
	assert.equal((await tool.execute("ok", { ...alternate, questionFormat: "condition_trap" })).isError, undefined);

	const off = context(history, { interleave: false });
	assert.match(createPracticeAgent(off, { engine }).state.systemPrompt, /Xen kẽ dạng bài: OFF/);
	assert.equal((await problemTool(createPracticeGate(off)).execute("off", pose)).isError, undefined);
	const single = context(history, undefined, ["mistake_1"]);
	assert.match(createPracticeAgent(single, { engine }).state.systemPrompt, /OFF \(single-pattern drill\)/);
	assert.equal((await problemTool(createPracticeGate(single)).execute("single", pose)).isError, undefined);

	const focus = [...history, { id: "focus", role: "user" as const, content: "Mình chỉ muốn luyện Bayes.", timestamp: 3 }];
	assert.equal(practicePedagogyState(focus).singlePattern, true);
	assert.equal(practicePedagogyState(focus, undefined, 0, "Xen kẽ các dạng bài.").singlePattern, false);
	assert.equal((await problemTool(createPracticeGate(context(focus))).execute("requested_single", pose)).isError, undefined);
});

test("fast skips 70%, assisted 0% does not earn mastery, and difficulty cannot jump the earned transfer step", async () => {
	const entry = { patternTag: "bayes_posterior", scaffoldLevel: 100 as const, transferLevel: 1 as const, unaided: true, outcome: "solved" };
	assert.equal(nextPracticeStage(entry, "fast").scaffoldLevel, 30);
	assert.equal(nextPracticeStage(entry, "balanced").scaffoldLevel, 70);
	const checkpoint = { ...entry, scaffoldLevel: 0 as const, transferLevel: 6 as const };
	assert.equal(nextPracticeStage(checkpoint, "deep").mastery, true);
	assert.deepEqual(nextPracticeStage({ ...checkpoint, unaided: false }, "deep"), { transferLevel: 6, scaffoldLevel: 30, mastery: false });
	assert.equal((await problemTool(createPracticeGate(context([], { studyMode: "fast" }))).execute("too_high",
		{ ...pose, transferLevel: 4 })).isError, true);
	assert.equal((await problemTool(createPracticeGate(context([], { studyMode: "deep" }))).execute("unearned_generalization",
		{ ...pose, transferLevel: 6 })).isError, true);
	const history = [...toolPair("problem", "low", { ...pose, transferLevel: 1 }), ...toolPair("conclude", "low_end", solve)];
	assert.equal((await problemTool(createPracticeGate(context(history, { studyMode: "deep" }))).execute("skip",
		{ ...pose, transferLevel: 5 })).isError, true);
	const gate = createPracticeGate(context(toolPair("problem", "checkpoint", { ...pose, scaffoldLevel: 0 })));
	assert.equal((await concludeTool(gate).execute("false_clean", { ...solve, rung: "R1" })).isError, true);
	assert.equal((await concludeTool(gate).execute("accurate", { ...solve, outcome: "solvedWithHints", rung: "R1" })).isError, undefined);
	assert.equal(gate.pedagogy!.recent.at(-1)?.unaided, false);
});

test("the per-session toggle defaults on and preserves existing chat preferences on patch and model updates", async () => {
	const chat = stores.chatStore.createChat("Drill", "practice", { studyMode: "deep" });
	const params = { params: Promise.resolve({ id: chat.id }) };
	const put = (body: unknown) => PUT(new Request("http://localhost", { method: "PUT", body: JSON.stringify(body) }), params);
	assert.equal(practicePedagogyState([]).interleave, true);
	assert.equal((await put({ interleave: "false" })).status, 400);
	assert.equal((await put({ interleave: false })).status, 200);
	assert.deepEqual(stores.chatStore.getChat(chat.id)?.settings, { studyMode: "deep", interleave: false });
	assert.equal((await put({ studyMode: "fast" })).status, 200);
	assert.deepEqual(stores.chatStore.getChat(chat.id)?.settings, { studyMode: "fast", interleave: false });
	const created = await POST(new Request("http://localhost/api/chats", {
		method: "POST", body: JSON.stringify({ title: "Đề ôn", kind: "practice", interleave: false }),
	}));
	assert.equal(created.status, 200);
	assert.equal(stores.chatStore.getChat((await created.json()).id)?.settings?.interleave, false);
});
