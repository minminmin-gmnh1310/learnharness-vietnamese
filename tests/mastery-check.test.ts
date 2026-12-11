import assert from "node:assert/strict";
import { test } from "node:test";
import { createFauxCore, fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { createTeacherAgent } from "../src/agent/teacher-agent.ts";
import type { TeacherToolContext } from "../src/agent/tools.ts";
import { quizBatchTool } from "../src/agent/tools/quiz-batch.ts";
import { planMasterySegment, studyModeSegment } from "../src/agent/prompt-segments.ts";
import { mistakeEvidence } from "../src/agent/subagents/mistakes.ts";
import type { ChatRecord } from "../src/core/contracts/chat.ts";
import { dismissAppends, inputAppends } from "../src/core/input-events.ts";
import { planMasteryState } from "../src/core/mastery-check.ts";
import { type LhMessage } from "../src/core/native-messages.ts";
import { dismissedAnswer } from "../src/core/question-core.ts";
import { gradeQuizBatch, QUIZ_BATCH_LABEL, QUIZ_BATCH_TOOL, quizBatchAnswer, type QuizBatch } from "../src/core/quiz-batch.ts";
import { STUDY_MODES } from "../src/core/settings.ts";

const tree = {
	nodes: ["roots", "rules", "proof", "transfer"].map((id) => ({ id, title: id })),
	edges: [{ from: "roots", to: "rules" }, { from: "rules", to: "proof" }, { from: "proof", to: "transfer" }],
	version: 1,
};
const planResult: LhMessage = {
	id: "plan-result", role: "toolResult", toolName: "plan_init", toolCallId: "plan", isError: false,
	content: [], details: { ok: true }, timestamp: 1,
};
function lesson(): ChatRecord {
	return { id: "session", title: "Lesson", createdAt: "", updatedAt: "", tree, messages: [planResult] };
}

function batch(mastery: "check" | "retest", steps: string[][], n: number, context: string): QuizBatch {
	return {
		mastery,
		questions: Array.from({ length: n }, (_, i) => ({
			question: `${context} · ${i + 1}`, options: ["A1", "B1", "C1", "D1"], correctIndex: 0,
			explanation: "Vì sao chọn A.", topic: "Chủ đề", stepIds: steps[i % steps.length]!,
		})),
	};
}

function pose(record: ChatRecord, quiz: QuizBatch, id: string) {
	record.messages.push({ ...fauxAssistantMessage([fauxToolCall(QUIZ_BATCH_TOOL, quiz, { id })], { stopReason: "toolUse" }), id: "pose-" + id });
}

function submit(record: ChatRecord, quiz: QuizBatch, id: string, misses: number[]) {
	pose(record, quiz, id);
	const graded = gradeQuizBatch(quiz, quiz.questions.map((_, index) => Number(misses.includes(index))))!;
	// The route recalculates the grade using the stored question, ignoring a client-supplied score.
	const [result] = inputAppends(record, { type: "answer", toolCallId: id, answer: quizBatchAnswer({ ...graded, score: graded.total, missed: [] }) });
	assert.equal(result?.role, "toolResult");
	record.messages.push(result);
	return result;
}

test("teaching prompts and real quiz tool agree on mode counts, interleaved step coverage and bypasses", async () => {
	const record = lesson();
	const steps = [["roots", "rules"], ["proof"], ["transfer"]];
	for (const studyMode of STUDY_MODES) {
		const [min, max] = studyMode === "fast" ? [5, 6] : [8, 12];
		assert.ok(studyModeSegment("teacher", studyMode).includes(`${min}–${max} interleaved questions`));
		assert.doesNotMatch(studyModeSegment("practice", studyMode), /end-of-plan mastery/);
		const tool = () => quizBatchTool(undefined, { getChat: () => record, studyMode });
		const oneTurn = tool();
		assert.equal((await oneTurn.execute("single", batch("check", steps, min, "Kiểm tra"))).terminate, true);
		assert.equal((await oneTurn.execute("duplicate", batch("check", steps, max, "Kiểm tra khác"))).isError, true);
		for (const count of [min, max]) assert.equal((await tool().execute("check", batch("check", steps, count, "Kiểm tra"))).terminate, true);
		for (const count of [min - 1, max + 1]) assert.equal((await tool().execute("check", batch("check", steps, count, "Kiểm tra"))).isError, true);
		assert.equal((await tool().execute("check", batch("check", steps.slice(1), min, "Thiếu bước"))).isError, true);
		assert.equal((await tool().execute("check", batch("check", [["foreign"]], min, "Bước lạ"))).isError, true);
	}
	const check = batch("check", steps, 8, "Tổng kết");
	for (const inactive of [{ ...record, tree: undefined }, { ...record, kind: "practice" as const }, { ...record, messages: [] }]) {
		assert.equal((await quizBatchTool(undefined, { getChat: () => inactive }).execute("check", check)).isError, true);
	}
	assert.equal((await quizBatchTool().execute("check", check)).isError, true);
});

test("a canonical check grades named steps and limits fresh retests to misses for two rounds", async () => {
	const record = lesson();
	const check = batch("check", [["roots"], ["rules", "proof"], ["transfer"]], 8, "Tổng kết");
	const result = submit(record, check, "check", [1]);
	assert.deepEqual(planMasteryState(record)?.remaining, ["rules", "proof"]);
	assert.deepEqual(mistakeEvidence(record.messages).map(({ grade }) => grade), ["missed"]);
	assert.match(JSON.stringify(result.content), /stepIds/);
	const faux = createFauxCore({});
	const ctx: TeacherToolContext = {
		chatId: record.id,
		chatStore: { getChat: () => record } as unknown as TeacherToolContext["chatStore"],
		jobStore: {} as TeacherToolContext["jobStore"],
		spawn: () => {},
	};
	const teacher = createTeacherAgent(ctx, { engine: { model: faux.getModel(), streamFn: faux.streamSimple } });
	assert.match(teacher.state.systemPrompt, /Only these stepIds still need work: rules, proof.*Plan vá lỗ hổng/);
	assert.ok(teacher.state.tools.some(({ name }) => name === QUIZ_BATCH_TOOL));
	const tool = () => quizBatchTool(undefined, { getChat: () => record });
	const first = batch("retest", [["rules"], ["proof"]], 3, "Biến thể thứ nhất");
	assert.equal((await tool().execute("again", check)).isError, true);
	assert.equal((await tool().execute("wide", batch("retest", [["roots"], ["proof"], ["rules"]], 3, "Câu khác"))).isError, true);
	assert.equal((await tool().execute("repeat", { ...first, questions: [{ ...first.questions[0]!, question: check.questions[0]!.question }, ...first.questions.slice(1)] })).isError, true);
	assert.equal((await tool().execute("round-1", first)).terminate, true);
	submit(record, first, "round-1", [1]);
	assert.deepEqual(planMasteryState(record)?.remaining, ["proof"]);
	const second = batch("retest", [["proof"]], 3, "Biến thể thứ hai");
	assert.equal((await tool().execute("round-2", second)).terminate, true);
	submit(record, second, "round-2", [0]);
	record.messages = JSON.parse(JSON.stringify(record.messages));
	assert.equal(planMasteryState(record)?.rounds, 2);
	assert.equal((await tool().execute("round-3", batch("retest", [["proof"]], 3, "Biến thể thứ ba"))).isError, true);
	assert.match(planMasterySegment(planMasteryState(record)), /Sổ lỗi/);
});

test("mastery closes without retests on a full pass, and Dừng ôn lại preserves submitted misses", async () => {
	const check = batch("check", [["roots", "rules", "proof", "transfer"]], 8, "Tổng kết");
	const passed = lesson();
	submit(passed, check, "pass", []);
	assert.match(planMasterySegment(planMasteryState(passed)), /Vở ghi/);
	const record = lesson();
	submit(record, check, "with-gaps", [1]);
	const retest = batch("retest", [["roots", "rules", "proof", "transfer"]], 3, "Biến thể");
	pose(record, retest, "retest");
	assert.equal(planMasteryState(record)?.awaiting, true);
	record.messages.push(...dismissAppends(record, { type: "dismiss", toolCallId: "retest", answer: dismissedAnswer("quiz", QUIZ_BATCH_LABEL) }));
	assert.equal(planMasteryState(record)?.stopped, true);
	assert.equal(mistakeEvidence(record.messages).length, 1);
	assert.equal((await quizBatchTool(undefined, { getChat: () => record }).execute("after-stop", retest)).isError, true);
});
