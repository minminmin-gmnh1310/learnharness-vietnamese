import React, { act } from "react";
import assert from "node:assert/strict";
import { test } from "node:test";
import { createRoot } from "react-dom/client";
import { parseHTML } from "linkedom";
import { QuizCard } from "../components/quiz-card.tsx";
import { quizBatchTool } from "../src/agent/tools/quiz-batch.ts";
import { mistakeEvidence } from "../src/agent/subagents/mistakes.ts";
import { inputAppends } from "../src/core/input-events.ts";
import { pendingQuestionOf, type LhMessage } from "../src/core/native-messages.ts";
import { QUIZ_BATCH_TOOL, gradeQuizBatch, parseQuizBatch, quizBatchAnswer } from "../src/core/quiz-batch.ts";
import { projectView } from "../src/core/view.ts";

const quiz = {
	questions: Array.from({ length: 3 }, (_, i) => ({
		question: `Tính $${i + 2}+1$`, options: ["3", "4", "5", "6"], correctIndex: i,
		explanation: "Cộng thêm một.", topic: "Phép cộng",
	})),
};
const posed: LhMessage = {
	id: "assistant-batch", role: "assistant", api: "faux", provider: "fixture", model: "fixture",
	timestamp: 1, stopReason: "toolUse",
	usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
	content: [{ type: "toolCall", id: "batch-call", name: QUIZ_BATCH_TOOL, arguments: quiz }],
};

test("quiz authoring accepts 3–15 unique questions with four options and a valid key", async () => {
	const questions = Array.from({ length: 15 }, (_, i) => ({ ...quiz.questions[0]!, question: `Câu ${i + 1}` }));
	assert.ok(parseQuizBatch({ questions }));
	for (const value of [
		{ questions: questions.slice(0, 2) }, { questions: [...questions, { ...questions[0], question: "Câu 16" }] },
		{ questions: [quiz.questions[0], quiz.questions[0], quiz.questions[1]] },
		{ questions: [{ ...quiz.questions[0], options: ["A", " a ", "C", "D"] }, ...quiz.questions.slice(1)] },
		{ questions: [{ ...quiz.questions[0], correctIndex: 4 }, ...quiz.questions.slice(1)] },
	]) assert.equal(parseQuizBatch(value), undefined);
	assert.equal((await quizBatchTool().execute("quiz", quiz)).terminate, true);
	assert.equal((await quizBatchTool(() => true).execute("quiz", quiz)).isError, true);
	assert.equal(gradeQuizBatch(quiz, [0, 1]), undefined);
	assert.equal(gradeQuizBatch(quiz, Array(3)), undefined);
});

test("the answer is canonically graded, projects after reload, and yields one Mistakes entry per missed question", () => {
	assert.equal(pendingQuestionOf([posed])?.tool, QUIZ_BATCH_TOOL);
	const result = gradeQuizBatch(quiz, [0, 0, 3])!;
	const declaredWrongScore = { ...result, score: 3, missed: [] };
	const [answer] = inputAppends({ messages: [posed] }, {
		type: "answer", toolCallId: "batch-call", answer: quizBatchAnswer(declaredWrongScore),
	});
	assert.equal(answer?.role, "toolResult");
	assert.deepEqual((answer.details as { batch: unknown }).batch, result);
	const modelResult = answer.content.find((part) => part.type === "text")?.text;
	assert.ok(modelResult);
	assert.equal(JSON.parse(modelResult).score, 1);
	assert.doesNotMatch(modelResult, /Cộng thêm một/);
	const reloaded: LhMessage[] = JSON.parse(JSON.stringify([posed, answer]));
	assert.equal(pendingQuestionOf(reloaded), null);
	const card = projectView(reloaded).flatMap(({ parts }) => parts).find(({ type }) => type === "tool-quiz_batch");
	assert.equal(card?.state, "output-available");
	assert.deepEqual((card?.output as { batch: unknown }).batch, result);
	assert.deepEqual(mistakeEvidence(reloaded).map(({ userAnswer, correctAnswer, grade }) => [userAnswer, correctAnswer, grade]),
		[["3", "4", "missed"], ["6", "5", "missed"]]);
	assert.throws(() => inputAppends({ messages: reloaded }, { type: "answer", toolCallId: "batch-call", answer: quizBatchAnswer(result) }), /no pending/);
});

test("the card advances by click and keyboard, restores drafts, and submits only on the summary action", async () => {
	const { window, document } = parseHTML("<html><body><div id='root'></div></body></html>");
	const drafts = new Map<string, string>();
	const globals = { React, window, document, Element: window.Element, HTMLElement: window.HTMLElement, IS_REACT_ACT_ENVIRONMENT: true,
		localStorage: { getItem: (key: string) => drafts.get(key) ?? null, setItem: (key: string, value: string) => drafts.set(key, value), removeItem: (key: string) => drafts.delete(key) } };
	const previous = new Map(Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
	Object.assign(globalThis, globals);
	const root = createRoot(document.getElementById("root")!);
	const submitted: unknown[] = [];
	let stopped = 0;
	const fetch = globalThis.fetch;
	globalThis.fetch = async () => assert.fail("Quiz selection should never make a network request");
	const mount = () => act(async () => root.render(<QuizCard batch={quiz} draftKey="quiz" onSubmit={(result) => submitted.push(result)} />));
	const button = (selector: string) => {
		const found = document.querySelector<HTMLButtonElement>(selector);
		assert.ok(found);
		return found;
	};
	const keydown = async (key: string) => {
		const event = new window.Event("keydown", { bubbles: true, cancelable: true });
		Object.defineProperty(event, "key", { value: key });
		await act(async () => document.querySelector("section")!.dispatchEvent(event));
	};
	try {
		await mount();
		assert.match(document.body.textContent ?? "", /Câu 1\/3/);
		await act(async () => button('button[aria-keyshortcuts="1 A"]').click());
		assert.match(document.body.textContent ?? "", /Câu 2\/3/);
		await act(async () => root.render(null));
		await mount();
		assert.match(document.body.textContent ?? "", /Câu 2\/3/);
		await keydown("1");
		assert.match(document.body.textContent ?? "", /Câu 3\/3/);
		await keydown("c");
		assert.match(document.body.textContent ?? "", /Kết quả · 2\/3/);
		assert.ok(document.querySelector("details"));
		assert.equal(submitted.length, 0);
		await act(async () => button("button").click());
		assert.deepEqual(submitted, [gradeQuizBatch(quiz, [0, 0, 2])]);
		await act(async () => root.render(<QuizCard key="retest" batch={{ ...quiz, mastery: "retest" }} draftKey="retest"
			onSubmit={(result) => submitted.push(result)} onStop={() => stopped++} />));
		const stop = [...document.querySelectorAll<HTMLButtonElement>("button")].find((control) => control.textContent === "Dừng ôn lại");
		assert.ok(stop);
		await act(async () => stop.click());
		assert.equal(stopped, 1);
		assert.equal(submitted.length, 1);
	} finally {
		await act(async () => root.unmount());
		globalThis.fetch = fetch;
		for (const [name, descriptor] of previous) {
			if (descriptor) Object.defineProperty(globalThis, name, descriptor);
			else Reflect.deleteProperty(globalThis, name);
		}
	}
});
