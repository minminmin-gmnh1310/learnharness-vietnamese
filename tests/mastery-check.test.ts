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
function lesson(completed = true): ChatRecord {
	const record: ChatRecord = { id: "session", title: "Lesson", createdAt: "", updatedAt: "", tree, messages: [planResult] };
	if (completed) for (const { id } of tree.nodes) answerStep(record, id, "correct");
	return record;
}

function answerStep(record: ChatRecord, nodeId: string, answer: "correct" | "incorrect" | "recall", type = "check") {
	const id = `step-${nodeId}-${record.messages.length}`;
	const tool = answer === "recall" ? "explain" : "quiz";
	const question = `Kiểm chứng bước ${nodeId}?`;
	const options = [{ label: "Đúng", value: "yes" }, { label: "Sai", value: "no" }];
	const call = tool === "explain" ? fauxToolCall(tool, { type, nodeId, question, correctAnswer: "Lập luận mẫu." }, { id })
		: fauxToolCall(tool, { type, nodeId, question, options, explanation: "Áp dụng định nghĩa.", correctAnswer: "yes" }, { id });
	record.messages.push({ ...fauxAssistantMessage([call], { stopReason: "toolUse" }), id: `pose-${id}` });
	record.messages.push(...inputAppends(record, { type: "answer", toolCallId: id, answer: {
		kind: tool, questionText: question, answeredAt: new Date().toISOString(), dontKnow: false,
		answers: tool === "quiz" ? [{ ...(options[answer === "correct" ? 0 : 1]!), index: answer === "correct" ? 1 : 2 }] : [],
		...(tool === "explain" ? { text: "Bài làm đã nộp." } : { correct: answer === "correct" }),
	} }));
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

test("mastery waits for saved checks on the current plan, including final free-recall confirmation", async () => {
	const record = lesson(false);
	const check = batch("check", [["roots", "rules", "proof", "transfer"]], 5, "Tổng kết");
	const tool = () => quizBatchTool(undefined, { getChat: () => record, studyMode: "fast" });
	const early = await tool().execute("early", check);
	assert.equal(early.isError, true);
	assert.match(JSON.stringify(early.content), /Teach and verify.*roots, rules, proof, transfer/);
	assert.equal((await tool().execute("drill", { questions: check.questions })).terminate, true);
	answerStep(record, "roots", "correct", "predict");
	answerStep(record, "rules", "incorrect");
	assert.deepEqual([...planMasteryState(record)!.completed], []);
	answerStep(record, "roots", "recall");
	answerStep(record, "rules", "correct");
	answerStep(record, "proof", "correct");
	const confirmed = { ...check, confirmedFinalStepId: "transfer" };
	assert.equal((await tool().execute("no-answer", confirmed)).isError, true);
	answerStep(record, "transfer", "recall");
	assert.equal((await tool().execute("no-confirmation", check)).isError, true);
	assert.equal((await tool().execute("wrong-step", { ...confirmed, confirmedFinalStepId: "proof" })).isError, true);
	record.messages = JSON.parse(JSON.stringify(record.messages));
	assert.equal((await tool().execute("complete", confirmed)).terminate, true);
	record.messages.push({ ...planResult, id: "replacement-plan" });
	assert.equal((await tool().execute("new-plan", confirmed)).isError, true);
});

test("revisiting a prerequisite for diagnosis cannot complete the current recall step", async () => {
	const record = lesson(false);
	// Mermaid allows declarations out of dependency order.
	record.tree = { ...tree, nodes: [...tree.nodes].reverse() };
	answerStep(record, "roots", "correct");
	answerStep(record, "rules", "recall");
	answerStep(record, "roots", "correct");
	assert.deepEqual([...planMasteryState(record)!.completed], ["roots"]);
	const check = batch("check", [["roots", "rules", "proof", "transfer"]], 5, "Tổng kết");
	const tool = () => quizBatchTool(undefined, { getChat: () => record, studyMode: "fast" });
	answerStep(record, "proof", "correct");
	answerStep(record, "transfer", "correct");
	assert.equal((await tool().execute("backtracked", check)).isError, true);
	answerStep(record, "rules", "recall");
	answerStep(record, "proof", "correct", "predict");
	assert.equal(planMasteryState(record)!.completed.has("rules"), false);
	assert.equal((await tool().execute("predicted", check)).isError, true);
	answerStep(record, "proof", "correct");
	assert.ok(planMasteryState(record)!.completed.has("rules"));
	assert.equal((await tool().execute("progressed", check)).terminate, true);
});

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
