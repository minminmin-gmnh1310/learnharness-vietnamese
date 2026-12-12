"use client";

import { BookOpenIcon, CheckIcon, ChevronDownIcon, CopyIcon, DownloadIcon } from "lucide-react";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { downloadFile, slugFilename } from "@/components/artifacts/download";
import { HostDialog } from "@/components/host-dialog";
import { HostMarkdown } from "@/components/host-markdown";
import { useOptionalInteractionLayers } from "@/components/interaction-layers";
import { copyText } from "@/components/md-blocks";
import { isInteractionScopeEligible } from "@/components/plugin-input-focus";
import { useSubjectAssignments, useSubjects } from "@/components/subject-snapshot";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { cn } from "@/lib/utils";
import { collectSessionNotebookNotes, compileSessionNotebookMarkdown, formatNotebookNoteMarkdown, kbdEventForAction, type LhMessage, type NotebookExtraction, type NotebookNote } from "@/src/core";

function useNotebookCopy() {
	const [feedback, setFeedback] = useState("");
	useEffect(() => {
		if (!feedback) return;
		const timer = setTimeout(() => setFeedback(""), 1600);
		return () => clearTimeout(timer);
	}, [feedback]);
	return {
		feedback,
		copied: feedback === "Đã sao chép",
		copy: async (text: string) => setFeedback(await copyText(text) ? "Đã sao chép" : "Không sao chép được"),
	};
}

export const NotebookNoteCard = memo(function NotebookNoteCard({ note }: { note: NotebookNote }) {
	const { copy, copied, feedback } = useNotebookCopy();
	return (
		<Collapsible className="my-2 w-full rounded-md border border-border/60 bg-muted/30 text-sm">
			<div className="flex items-center">
				<CollapsibleTrigger className="group flex min-w-0 flex-1 items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-muted-foreground hover:text-foreground">
					<BookOpenIcon aria-hidden className="size-3.5 shrink-0" />
					<span className="flex-1 truncate">Ghi vào vở: {note.title}</span>
					<ChevronDownIcon aria-hidden className="size-3.5 shrink-0 transition-transform group-aria-expanded:rotate-180 motion-reduce:transition-none" />
				</CollapsibleTrigger>
				<Button type="button" size="icon-xs" variant="ghost" className="mr-1 text-muted-foreground" title={feedback || "Sao chép ghi chú"}
					aria-label="Sao chép ghi chú" onClick={() => void copy(formatNotebookNoteMarkdown(note))}>
					{copied ? <CheckIcon aria-hidden /> : <CopyIcon aria-hidden />}
				</Button>
				<span className="sr-only" role="status">{feedback}</span>
			</div>
			<CollapsibleContent className="overflow-hidden data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:slide-out-to-top-2 data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:slide-in-from-top-2 motion-reduce:animate-none">
				<div className="border-t border-border/60 px-3 py-2"><HostMarkdown text={note.markdown} /></div>
			</CollapsibleContent>
		</Collapsible>
	);
});

export const SessionNotebook = memo(function SessionNotebook({ chatId, initialSubjectId, title, messages, readNote }: {
	chatId: string;
	initialSubjectId: string | null;
	title: string;
	messages: readonly LhMessage[];
	readNote: (text: string) => NotebookExtraction;
}) {
	const [open, setOpen] = useState(false);
	const triggerRef = useRef<HTMLButtonElement>(null);
	const scrollerRef = useRef<HTMLDivElement>(null);
	const mountScroller = useCallback((node: HTMLDivElement | null) => {
		scrollerRef.current = node;
		if (node) node.scrollTop = node.scrollHeight;
	}, []);
	const controller = useOptionalInteractionLayers();
	useEffect(() => {
		const eventName = kbdEventForAction("toggle-session-notebook");
		const toggle = (event: Event) => {
			if (event.defaultPrevented || !isInteractionScopeEligible(open ? scrollerRef.current : triggerRef.current, controller)) return;
			event.preventDefault();
			if (!open && document.activeElement === document.body) triggerRef.current?.focus({ preventScroll: true });
			setOpen(!open);
		};
		window.addEventListener(eventName, toggle);
		return () => window.removeEventListener(eventName, toggle);
	}, [controller, open]);
	const notes = useMemo(() => collectSessionNotebookNotes(messages, readNote), [messages, readNote]);
	const subjects = useSubjects();
	const assignment = useSubjectAssignments().get(chatId);
	const subjectName = subjects.find(({ id }) => id === (assignment ? assignment.subjectId : initialSubjectId))?.name;
	const preview = useMemo(() => open && notes.length ? compileSessionNotebookMarkdown({ sessionTitle: title, subjectName, notes }) : "",
		[open, notes, title, subjectName]);
	const exportMarkdown = () => compileSessionNotebookMarkdown({ sessionTitle: title, subjectName, notes });
	const { copy, copied, feedback } = useNotebookCopy();
	return (
		<>
			<button ref={triggerRef} type="button" aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(true)}
				className={cn("lh-no-drag flex shrink-0 items-center gap-1 rounded-full border px-2 py-0.5 text-xs hover:bg-accent hover:text-foreground",
					notes.length ? "text-foreground" : "text-muted-foreground")}>
				<BookOpenIcon aria-hidden className="size-3 shrink-0" /> Vở ghi ({notes.length})
			</button>
			<HostDialog open={open} onClose={() => { setOpen(false); return "closed"; }} aria-label="Vở ghi của phiên"
				initialFocusRef={scrollerRef} returnFocusFallback={open ? triggerRef.current ?? undefined : undefined}
				backdropProps={{ className: "fixed inset-0 flex items-center justify-center bg-background/80" }}
				frame={<section className="lh-no-drag flex max-h-[80dvh] w-[min(92vw,69rem)] flex-col rounded-xl border bg-card shadow-xl" />}>
				<div ref={mountScroller} tabIndex={-1} className="min-h-0 flex-1 overflow-auto px-4 py-3">
					{preview ? <HostMarkdown text={preview} /> : <p className="text-sm text-muted-foreground">Phiên này chưa có ghi chú nào.</p>}
				</div>
				<div className="flex flex-wrap items-center gap-2 border-t px-4 py-3">
					<Button size="sm" variant="outline" disabled={!notes.length} onClick={() => void copy(exportMarkdown())}>
						{copied ? <CheckIcon aria-hidden /> : <CopyIcon aria-hidden />} {copied ? feedback : "Copy toàn bộ"}
					</Button>
					<span className="sr-only" role="status">{feedback}</span>
					<Button size="sm" variant="outline" disabled={!notes.length} onClick={() => {
						const slug = slugFilename((title.trim() || "Phiên học").replace(/[đĐ]/g, "d"));
						downloadFile(`${slug}-vo-ghi.md`, exportMarkdown(), "text/markdown;charset=utf-8");
					}}><DownloadIcon aria-hidden /> Xuất .md</Button>
					<Button size="sm" variant="ghost" className="ml-auto" onClick={() => setOpen(false)}>Đóng</Button>
				</div>
			</HostDialog>
		</>
	);
});
