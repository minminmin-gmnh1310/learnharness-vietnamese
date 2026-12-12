"use client";

import { useEffect, useRef, useState } from "react";
import type { MistakeReviewQuestion, MistakeReviewResult } from "@/src/core";
import { HostDialog } from "@/components/host-dialog";
import { HostMarkdown } from "@/components/host-markdown";
import { refreshMistakes } from "@/components/mistakes-snapshot";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export interface MistakeDrillQueue {
	ids: readonly string[];
	title: string;
	revisit: boolean;
}

async function request<T>(method: "POST" | "PUT", body: object, signal: AbortSignal, fallback: string): Promise<T> {
	let response: Response;
	try {
		response = await fetch("/api/mistakes/drill", {
			method, signal, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
		});
	} catch { throw new Error(fallback); }
	const data = await response.json().catch(() => null);
	if (!response.ok || !data || typeof data !== "object" || Array.isArray(data)) {
		throw new Error(typeof data?.error === "string" && data.error.trim() ? data.error : fallback);
	}
	return data as T;
}

const loadError = "Chưa tạo được câu ôn. Hãy thử lại.";
const gradeError = "Chưa lưu được kết quả. Hãy gửi lại cùng đáp án.";

async function loadQuestion(mistakeId: string, revisit: boolean, signal: AbortSignal) {
	const next = await request<MistakeReviewQuestion>("POST", { mistakeId, revisit }, signal, loadError);
	if (typeof next.id !== "string" || typeof next.question !== "string" || !Array.isArray(next.options) ||
		next.options.length !== 4 || next.options.some(option => typeof option !== "string")) throw new Error(loadError);
	return next;
}

type DrillProps = { queue: MistakeDrillQueue; onDone: (reviewed: number, fixed: number) => void };

export function MistakeDrill(props: DrillProps) {
	return <DrillRun key={JSON.stringify([props.queue.revisit, props.queue.ids])} {...props} />;
}

function DrillRun({ queue, onDone }: DrillProps) {
	const [index, setIndex] = useState(0);
	const [retry, setRetry] = useState(0);
	const [question, setQuestion] = useState<MistakeReviewQuestion>();
	const [selection, setSelection] = useState<number>();
	const [feedback, setFeedback] = useState<MistakeReviewResult>();
	const [error, setError] = useState("");
	const [grading, setGrading] = useState(false);
	const [attempted, setAttempted] = useState(false);
	const generator = useRef<AbortController | null>(null);
	const prefetched = useRef(new Map<number, { promise: Promise<MistakeReviewQuestion | undefined>; controller: AbortController; startedAt: number }>());
	const mounted = useRef(false);
	const progress = useRef({ reviewed: 0, fixed: 0 });
	const submitting = useRef(false);
	const stopping = useRef(false);
	const closed = useRef(false);
	const mistakeId = queue.ids[index]!;

	useEffect(() => {
		mounted.current = true;
		return () => {
			mounted.current = false;
			for (const pending of prefetched.current.values()) pending.controller.abort();
			prefetched.current.clear();
		};
	}, []);

	useEffect(() => {
		const cached = prefetched.current.get(index);
		prefetched.current.delete(index);
		// The server expires unused cards after 15 minutes.
		const prefetchedCard = cached && Date.now() - cached.startedAt < 14 * 60_000 ? cached : undefined;
		if (!prefetchedCard) cached?.controller.abort();
		const controller = prefetchedCard?.controller ?? new AbortController();
		generator.current = controller;
		void (async () => {
			const prepared = await prefetchedCard?.promise;
			controller.signal.throwIfAborted();
			return prepared ?? loadQuestion(mistakeId, queue.revisit, controller.signal);
		})()
			.then(next => { if (!controller.signal.aborted) setQuestion(next); })
			.catch(failure => { if (!controller.signal.aborted) setError(failure.message); });
		return () => controller.abort();
	}, [index, mistakeId, queue.revisit, retry]);

	useEffect(() => {
		const next = index + 1;
		const nextId = queue.ids[next];
		if (!question || !nextId || stopping.current || prefetched.current.has(next)) return;
		const controller = new AbortController();
		const promise = loadQuestion(nextId, queue.revisit, controller.signal).catch(() => undefined);
		prefetched.current.set(next, { promise, controller, startedAt: Date.now() });
	}, [index, question, queue.ids, queue.revisit]);

	const stop = () => {
		stopping.current = true;
		generator.current?.abort();
		for (const pending of prefetched.current.values()) pending.controller.abort();
		prefetched.current.clear();
		if (submitting.current) return "blocked" as const;
		if (!closed.current) {
			closed.current = true;
			onDone(progress.current.reviewed, progress.current.fixed);
		}
		return "closed" as const;
	};

	const submit = async () => {
		if (!question || selection === undefined || feedback || submitting.current || stopping.current) return;
		submitting.current = true;
		setGrading(true);
		setAttempted(true);
		setError("");
		try {
			const result = await request<MistakeReviewResult>("PUT", { id: question.id, selection }, AbortSignal.timeout(15_000), gradeError);
			if (typeof result.passed !== "boolean" || !Number.isInteger(result.correctIndex) ||
				!question.options[result.correctIndex] || typeof result.explanation !== "string") throw new Error(gradeError);
			progress.current.reviewed++;
			if (result.passed) progress.current.fixed++;
			if (mounted.current) setFeedback(result);
		} catch (failure) {
			if (mounted.current) setError(failure instanceof Error ? failure.message : gradeError);
		} finally {
			void refreshMistakes(true);
			submitting.current = false;
			if (mounted.current) {
				setGrading(false);
				if (stopping.current) stop();
			}
		}
	};

	const advance = () => {
		if (index === queue.ids.length - 1) { stop(); return; }
		setQuestion(undefined);
		setSelection(undefined);
		setFeedback(undefined);
		setAttempted(false);
		setError("");
		setIndex(index + 1);
	};

	return <HostDialog open aria-label={queue.title} onClose={stop}
		backdropProps={{ className: "fixed inset-0 flex items-center justify-center bg-background/80" }}
		frame={<section className="lh-no-drag flex max-h-[88dvh] w-[min(92vw,44rem)] flex-col rounded-xl border bg-card shadow-xl" />}>
		<header className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-3">
			<div className="min-w-0">
				<h2 className="font-medium">{queue.title}</h2>
				<p className="text-sm text-muted-foreground">Lỗi {index + 1}/{queue.ids.length}</p>
			</div>
			<Button type="button" size="sm" variant="outline" onClick={stop}>Dừng ôn</Button>
		</header>
		<div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-4 py-3">
			{error && <p role="alert" className="text-sm text-destructive">{error}</p>}
			{!question && (error
				? <Button type="button" variant="outline" onClick={() => { setError(""); setRetry(retry + 1); }}>Thử lại</Button>
				: <p role="status" className="text-sm text-muted-foreground">Đang tạo câu ôn mới…</p>)}
			{question && <>
				<HostMarkdown text={question.question} />
				<div role="group" aria-label="Đáp án" className="grid gap-2">
					{question.options.map((option, i) => <button key={i} type="button" aria-pressed={selection === i} disabled={attempted}
						onClick={() => setSelection(i)} className={cn("flex gap-2 rounded-md border p-2 text-left text-sm",
							feedback?.correctIndex === i ? "border-primary bg-primary/10" : selection === i && "border-primary/60 bg-muted")}>
						<span className="font-medium">{String.fromCharCode(65 + i)}.</span><HostMarkdown text={option} />
					</button>)}
				</div>
				{feedback && <div role="status" className="rounded-md border bg-muted/40 p-3 text-sm">
					<p className="font-medium">{feedback.passed ? "Đúng. Đã đánh dấu lỗi này là đã khắc phục." : "Chưa đúng. Lỗi này vẫn cần ôn."}</p>
					<HostMarkdown text={feedback.explanation} />
				</div>}
			</>}
		</div>
		{question && <footer className="flex justify-end border-t px-4 py-3">
			{feedback
				? <Button type="button" onClick={advance}>{index === queue.ids.length - 1 ? "Hoàn tất" : "Câu tiếp theo"}</Button>
				: <Button type="button" disabled={grading || selection === undefined} onClick={() => void submit()}>{grading ? "Đang lưu kết quả…" : "Kiểm tra đáp án"}</Button>}
		</footer>}
	</HostDialog>;
}
