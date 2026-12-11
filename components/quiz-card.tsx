"use client";

import { useEffect, useState, type KeyboardEvent } from "react";
import { ToolContentResponse } from "@/components/ai-elements/message";
import { Button } from "@/components/ui/button";
import { gradeQuizBatch, isQuizBatchDraft, QUIZ_BATCH_LABEL, type QuizBatch, type QuizBatchResult } from "@/src/core";

const choices = ["A", "B", "C", "D"] as const;

export function quizDraftKey(chatId: string, toolCallId: string): string {
	return `lh:quiz-batch:${JSON.stringify([chatId, toolCallId])}`;
}

function readDraft(key: string, limit: number): number[] {
	try {
		const value: unknown = JSON.parse(localStorage.getItem(key) ?? "null");
		return isQuizBatchDraft(value, limit) ? value : [];
	} catch { return []; }
}

export function QuizBatchSummary({ result, clearDraft }: { result: QuizBatchResult; clearDraft?: string }) {
	useEffect(() => {
		if (clearDraft) try { localStorage.removeItem(clearDraft); } catch { /* The transcript already has the result. */ }
	}, [clearDraft]);
	return <div className="grid gap-2">
		<p role="status" className="text-sm font-semibold">Kết quả · {result.score}/{result.total}</p>
		{result.missed.length > 0 && <details className="rounded-md border px-3 py-2 text-sm">
			<summary className="cursor-pointer">Xem lại {result.missed.length} câu sai</summary>
			<div className="divide-y">
				{result.missed.map(({ index, question, selected, correct, explanation, topic }) => <section key={index} className="grid gap-1.5 py-2">
					<p className="font-medium">Câu {index + 1}{topic && ` · ${topic}`}</p>
					<ToolContentResponse>{question}</ToolContentResponse>
					<div className="text-muted-foreground">Bạn chọn<ToolContentResponse>{selected}</ToolContentResponse></div>
					<div>Đáp án đúng<ToolContentResponse>{correct}</ToolContentResponse></div>
					<ToolContentResponse>{explanation}</ToolContentResponse>
				</section>)}
			</div>
		</details>}
	</div>;
}

export function QuizCard({ batch, draftKey, disabled, onSubmit, onStop }: {
	batch: QuizBatch;
	draftKey: string;
	disabled?: boolean;
	onSubmit: (result: QuizBatchResult) => void;
	onStop?: () => void;
}) {
	const [selections, setSelections] = useState(() => readDraft(draftKey, batch.questions.length));
	const item = batch.questions[selections.length];
	const result = gradeQuizBatch(batch, selections);
	const choose = (index: number) => {
		if (disabled || !item) return;
		const next = [...selections, index];
		setSelections(next);
		try { localStorage.setItem(draftKey, JSON.stringify(next)); } catch { /* Keep the active card usable. */ }
	};
	const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
		if (!item || disabled || event.altKey || event.ctrlKey || event.metaKey || event.repeat) return;
		const number = /^[1-4]$/.test(event.key) ? Number(event.key) - 1 : choices.findIndex((key) => key === event.key.toUpperCase());
		if (number < 0) return;
		event.preventDefault();
		event.stopPropagation();
		choose(number);
	};
	return <section data-response-dock-focus="" tabIndex={0} onKeyDown={onKeyDown} aria-label={QUIZ_BATCH_LABEL} className="grid max-h-[55dvh] gap-3 overflow-y-auto px-4 py-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
		{batch.mastery && <header className="flex flex-wrap items-center justify-between gap-2">
			<h3 className="font-semibold">{batch.mastery === "check" ? "Kiểm tra tổng kết" : "Kiểm tra lại phần còn yếu"}</h3>
			{onStop && <Button type="button" variant="ghost" size="sm" disabled={disabled} onClick={onStop}>
				{batch.mastery === "check" ? "Bỏ qua kiểm tra" : "Dừng ôn lại"}
			</Button>}
		</header>}
		{item && <>
			<p aria-live="polite" className="font-medium">Câu {selections.length + 1}/{batch.questions.length}{item.topic && ` · ${item.topic}`}</p>
			<ToolContentResponse>{item.question}</ToolContentResponse>
			<div className="grid gap-1.5">
				{item.options.map((option, index) => <button type="button" key={index}
					aria-keyshortcuts={`${index + 1} ${choices[index]}`} disabled={disabled} onClick={() => choose(index)}
					className="flex items-start gap-2 rounded-md border px-2.5 py-1.5 text-left hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50">
					<span aria-hidden className="shrink-0 font-semibold">{choices[index]}</span><ToolContentResponse>{option}</ToolContentResponse>
				</button>)}
			</div>
		</>}
		{result && <>
			<QuizBatchSummary result={result} />
			<Button type="button" size="sm" disabled={disabled} className="justify-self-start" onClick={() => onSubmit(result)}>Gửi kết quả</Button>
		</>}
	</section>;
}
