"use client";

import Link from "next/link";
import { useEffect, useId, useRef, useState } from "react";
import { BookOpenIcon } from "lucide-react";
import { downloadFile, slugFilename } from "@/components/artifacts/download";
import { HostDialog } from "@/components/host-dialog";
import { HostMarkdown } from "@/components/host-markdown";
import { copyText } from "@/components/md-blocks";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { formatNotebookNoteMarkdown, subjectRawNotebookMarkdown, type CompiledSubjectNotebook, type SubjectNotebookEntry, type SubjectNotebookSnapshot } from "@/src/core";

const unknownError = "Không tải được vở ghi môn học. Hãy thử lại.";
const compileError = "Không biên soạn được vở ghi. Hãy thử lại.";

async function loadNotebook(url: string, signal?: AbortSignal) {
	const response = await fetch(url, { cache: "no-store", signal });
	if (!response.ok) throw new Error(unknownError);
	return await response.json() as SubjectNotebookSnapshot;
}

export function SubjectNotebook({ subjectId, subjectName, onOpenSource }: { subjectId: string; subjectName: string; onOpenSource?: () => void }) {
	const url = `/api/subjects/${encodeURIComponent(subjectId)}/notebook`;
	const heading = useId();
	const [open, setOpen] = useState(false);
	const [tab, setTab] = useState<"compiled" | "raw">("compiled");
	const [snapshot, setSnapshot] = useState<SubjectNotebookSnapshot>();
	const [loading, setLoading] = useState(false);
	const [compiling, setCompiling] = useState(false);
	const [error, setError] = useState("");
	const [copyStatus, setCopyStatus] = useState("");
	const failed = useRef(new Map<string, string>());
	const running = useRef(false);
	const prefetch = useRef<AbortController | null>(null);
	const readTicket = useRef(0);
	const loadedFingerprint = useRef<string | undefined>(undefined);
	const filename = slugFilename(subjectName.replace(/[đĐ]/g, "d")) || "mon-hoc";

	useEffect(() => {
		const controller = new AbortController();
		prefetch.current = controller;
		void loadNotebook(url, controller.signal).then(data => {
			if (controller.signal.aborted) return;
			loadedFingerprint.current = data.sourceFingerprint;
			setSnapshot(data);
		}, () => {});
		return () => controller.abort();
	}, [url]);

	const compile = async (data: SubjectNotebookSnapshot, force: boolean) => {
		if (running.current || !data.rawEntries.length) return;
		const key = data.sourceFingerprint;
		if (!force && data.savedCompiled?.sourceFingerprint === key) return;
		const previousError = failed.current.get(key);
		if (!force && previousError) { setError(previousError); return; }
		running.current = true;
		failed.current.delete(key);
		setCompiling(true);
		setError("");
		try {
			const response = await fetch(`${url}/compile`, {
				method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ force }),
			});
			const result = await response.json().catch(() => null) as { error?: string; compiled?: CompiledSubjectNotebook } | null;
			if (!response.ok || !result?.compiled) {
				const message = typeof result?.error === "string" && result.error.trim() ? result.error : compileError;
				if (response.status >= 400 && response.status < 500 && response.status !== 408 && response.status !== 429) {
					failed.current.set(key, message);
				}
				setError(message);
				return;
			}
			const compiled = result.compiled;
			failed.current.delete(compiled.sourceFingerprint);
			if (compiled.sourceFingerprint !== loadedFingerprint.current) {
				const ticket = ++readTicket.current;
				try {
					const latest = await loadNotebook(url);
					if (ticket === readTicket.current) {
						loadedFingerprint.current = latest.sourceFingerprint;
						setSnapshot(latest);
					}
				} finally {
					if (ticket === readTicket.current) setLoading(false);
				}
			} else {
				setSnapshot(current => current?.sourceFingerprint === compiled.sourceFingerprint ? { ...current, savedCompiled: compiled } : current);
			}
		} catch {
			setError(compileError);
		} finally {
			running.current = false;
			setCompiling(false);
		}
	};

	const refresh = async (force = false) => {
		prefetch.current?.abort();
		const ticket = ++readTicket.current;
		setLoading(true);
		setError("");
		try {
			const data = await loadNotebook(url);
			if (ticket !== readTicket.current) return;
			loadedFingerprint.current = data.sourceFingerprint;
			setSnapshot(data);
			setLoading(false);
			void compile(data, force);
		} catch {
			if (ticket !== readTicket.current) return;
			setError(unknownError);
			setLoading(false);
		}
	};

	const copy = async (markdown: string) => {
		setCopyStatus(await copyText(markdown) ? "Đã sao chép" : "Không sao chép được.");
	};
	const count = snapshot?.rawEntries.length;
	const guide = snapshot?.savedCompiled?.compiledMarkdown;
	return <>
		<Button type="button" size="sm" variant="outline" onClick={() => {
			setTab("compiled"); setCopyStatus(""); setOpen(true); void refresh();
		}}><BookOpenIcon aria-hidden />Vở ghi môn học{count !== undefined ? ` (${count})` : ""}</Button>
		<HostDialog open={open} onClose={() => { setOpen(false); return "closed"; }} aria-labelledby={heading}
			backdropProps={{ className: "fixed inset-0 flex items-center justify-center bg-background/80" }}
			frame={<section className="lh-no-drag flex max-h-[85dvh] w-[min(52rem,calc(100vw-2rem))] flex-col rounded-xl border bg-card shadow-xl" />}>
			<header className="space-y-3 border-b px-4 py-3">
				<div className="flex items-center justify-between gap-2">
					<h2 id={heading} className="truncate text-base font-medium">Vở ghi môn học · {subjectName}</h2>
					<Button type="button" size="sm" variant="ghost" onClick={() => setOpen(false)}>Đóng</Button>
				</div>
				<nav aria-label="Nội dung vở ghi môn học" className="flex flex-wrap gap-2">
					<Button type="button" size="sm" variant={tab === "compiled" ? "secondary" : "ghost"} aria-pressed={tab === "compiled"} onClick={() => setTab("compiled")}>Bản biên soạn</Button>
					<Button type="button" size="sm" variant={tab === "raw" ? "secondary" : "ghost"} aria-pressed={tab === "raw"} onClick={() => setTab("raw")}>Ghi chú gốc{count !== undefined ? ` (${count})` : ""}</Button>
				</nav>
			</header>
			<div className="min-h-0 flex-1 space-y-3 overflow-auto px-4 py-3">
				{error && (tab === "compiled" || !snapshot) && <div className="flex flex-wrap items-center gap-2 rounded-md border p-2">
					<p role="alert" className="text-sm text-destructive">{error}</p>
					<Button type="button" size="sm" variant="outline" disabled={loading || compiling} onClick={() => void refresh(true)}>Thử lại</Button>
				</div>}
				{loading && !snapshot && <p role="status" className="text-sm text-muted-foreground">Đang tải vở ghi…</p>}
				{count === 0 && <p className="text-sm text-muted-foreground">Môn học này chưa có ghi chú nào. Ghi chú từ thẻ “Ghi vào vở” sẽ xuất hiện ở đây.</p>}
				{tab === "compiled" && count !== 0 && <>
					<div className="flex flex-wrap gap-2">
						<Button type="button" size="sm" variant="outline" disabled={!count || compiling || loading} onClick={() => void refresh(true)}>Biên soạn lại</Button>
						<Button type="button" size="sm" variant="outline" disabled={!guide} onClick={() => guide && void copy(guide)}>Sao chép</Button>
						<Button type="button" size="sm" variant="outline" disabled={!guide} onClick={() => guide && downloadFile(`${filename}-vo-ghi-bien-soan.md`, guide, "text/markdown;charset=utf-8")}>Xuất .md</Button>
					</div>
					{compiling && <p role="status" className="rounded-md bg-muted px-3 py-2 text-sm text-muted-foreground">
						{guide ? "Đang tự động cập nhật bản biên soạn với ghi chú mới..." : "Đang biên soạn ghi chú theo chủ đề…"}
					</p>}
					{guide && <HostMarkdown text={guide} />}
				</>}
				{tab === "raw" && !!count && snapshot && <RawNotes entries={snapshot.rawEntries} subjectName={subjectName} filename={filename} copy={copy}
					onOpenSource={() => { setOpen(false); onOpenSource?.(); }} />}
				<span role="status" className="text-xs text-muted-foreground">{copyStatus}</span>
			</div>
		</HostDialog>
	</>;
}

function RawNotes({ entries, subjectName, filename, copy, onOpenSource }: {
	entries: readonly SubjectNotebookEntry[];
	subjectName: string;
	filename: string;
	copy: (markdown: string) => Promise<void>;
	onOpenSource: () => void;
}) {
	const [grouped, setGrouped] = useState(false);
	const [query, setQuery] = useState("");
	const [session, setSession] = useState("");
	const sessions = [...new Map(entries.map(entry => [entry.sessionId, entry])).values()]
		.sort((a, b) => b.sessionCreatedAt.localeCompare(a.sessionCreatedAt) || a.sessionId.localeCompare(b.sessionId));
	const activeSession = sessions.some(entry => entry.sessionId === session) ? session : "";
	const needle = query.trim().normalize("NFC").toLocaleLowerCase("vi");
	const visible = entries.filter(entry => (!activeSession || entry.sessionId === activeSession) &&
		[entry.title, entry.markdown, entry.sessionTitle].some(value => value.normalize("NFC").toLocaleLowerCase("vi").includes(needle)));
	const renderNote = (entry: SubjectNotebookEntry) => <article key={entry.id} className="space-y-2 rounded-lg border p-3">
		<div className="flex flex-wrap items-baseline justify-between gap-2">
			<h4 className="font-medium">{entry.sessionOrder}. {entry.title}</h4>
			<Button type="button" size="sm" variant="ghost" onClick={() => void copy(formatNotebookNoteMarkdown(entry))}>Sao chép ghi chú</Button>
		</div>
		<Link href={`/chat/${encodeURIComponent(entry.sessionId)}`} onNavigate={onOpenSource} className="block text-xs text-muted-foreground underline">Từ: {entry.sessionTitle}</Link>
		<HostMarkdown text={entry.markdown} />
	</article>;

	return <div className="space-y-3">
		<div className="flex flex-wrap gap-2">
			<Button type="button" size="sm" variant={!grouped ? "secondary" : "ghost"} aria-pressed={!grouped} onClick={() => setGrouped(false)}>Mới nhất</Button>
			<Button type="button" size="sm" variant={grouped ? "secondary" : "ghost"} aria-pressed={grouped} onClick={() => setGrouped(true)}>Theo bài học</Button>
			<Button type="button" size="sm" variant="outline" onClick={() => void copy(subjectRawNotebookMarkdown(subjectName, entries))}>Sao chép tất cả</Button>
			<Button type="button" size="sm" variant="outline" onClick={() => downloadFile(`${filename}-vo-ghi-goc.md`, subjectRawNotebookMarkdown(subjectName, entries), "text/markdown;charset=utf-8")}>Xuất .md</Button>
		</div>
		<div className="flex flex-wrap gap-2">
			<Input aria-label="Tìm ghi chú" className="min-w-40 flex-1" placeholder="Tìm công thức, khái niệm hoặc tên bài..." value={query} onInput={event => setQuery(event.currentTarget.value)} />
			{sessions.length >= 2 && <select aria-label="Lọc theo đoạn chat" className="max-w-full rounded-md border bg-background px-2 text-sm" value={activeSession} onChange={event => setSession(event.currentTarget.value)}>
				<option value="">Tất cả đoạn chat</option>
				{sessions.map(entry => <option key={entry.sessionId} value={entry.sessionId}>{entry.sessionTitle}</option>)}
			</select>}
		</div>
		{!visible.length && <p className="text-sm text-muted-foreground">Không tìm thấy ghi chú phù hợp.</p>}
		{grouped ? sessions.map(({ sessionId, sessionTitle }) => {
			const notes = visible.filter(entry => entry.sessionId === sessionId).sort((a, b) => a.sessionOrder - b.sessionOrder);
			return notes.length ? <section key={sessionId} className="space-y-2"><h3 className="text-sm font-medium">{sessionTitle}</h3>{notes.map(renderNote)}</section> : null;
		}) : [...visible].reverse().map(renderNote)}
	</div>;
}
