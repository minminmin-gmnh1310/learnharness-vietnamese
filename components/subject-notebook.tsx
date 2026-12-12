"use client";

import Link from "next/link";
import { memo, useCallback, useDeferredValue, useEffect, useId, useMemo, useRef, useState } from "react";
import { BookOpenIcon } from "lucide-react";
import { downloadFile, slugFilename } from "@/components/artifacts/download";
import { HostDialog } from "@/components/host-dialog";
import { HostMarkdown } from "@/components/host-markdown";
import { copyText } from "@/components/md-blocks";
import { useModelCatalog } from "@/components/model-catalog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { AUTH_PROVIDER_KEYS, DEFAULT_STUDY_MODE, formatNotebookNoteMarkdown, subjectNotebookDefaultRoute, subjectRawNotebookMarkdown,
	type AgentModelRef, type CompiledSubjectNotebook, type StudyMode, type SubjectNotebookEntry, type SubjectNotebookSnapshot } from "@/src/core";

const unknownError = "Không tải được vở ghi môn học. Hãy thử lại.";
const compileError = "Không biên soạn được vở ghi. Hãy thử lại.";

async function loadNotebook(url: string, signal?: AbortSignal) {
	const response = await fetch(url, { cache: "no-store", signal });
	if (!response.ok) throw new Error(unknownError);
	return await response.json() as SubjectNotebookSnapshot;
}

export function SubjectNotebook({ subjectId, subjectName, studyMode = DEFAULT_STUDY_MODE, onOpenSource }: {
	subjectId: string; subjectName: string; studyMode?: StudyMode; onOpenSource?: () => void;
}) {
	const url = `/api/subjects/${encodeURIComponent(subjectId)}/notebook`;
	const heading = useId();
	const [open, setOpen] = useState(false);
	const [tab, setTab] = useState<"compiled" | "raw">("compiled");
	const [snapshot, setSnapshot] = useState<SubjectNotebookSnapshot>();
	const [loading, setLoading] = useState(false);
	const [compiling, setCompiling] = useState(false);
	const [error, setError] = useState("");
	const [copyStatus, setCopyStatus] = useState("");
	const [model, setModel] = useState<AgentModelRef>();
	const [pendingProvider, setPendingProvider] = useState<string>();
	const [savingModel, setSavingModel] = useState(false);
	const failed = useRef(new Map<string, string>());
	const running = useRef(false);
	const prefetch = useRef<AbortController | null>(null);
	const readTicket = useRef(0);
	const loadedFingerprint = useRef<string | undefined>(undefined);
	const filename = slugFilename(subjectName.replace(/[đĐ]/g, "d")) || "mon-hoc";

	const rememberModel = async (next?: AgentModelRef) => {
		setSavingModel(true);
		setError("");
		try {
			const response = await fetch(url, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ model: next ?? null }) });
			if (!response.ok) throw new Error();
			setModel(next);
			setPendingProvider(undefined);
		} catch {
			setError("Không lưu được model biên soạn. Hãy chọn lại.");
		} finally {
			setSavingModel(false);
		}
	};

	useEffect(() => {
		const controller = new AbortController();
		prefetch.current = controller;
		void loadNotebook(url, controller.signal).then(data => {
			if (controller.signal.aborted) return;
			loadedFingerprint.current = data.sourceFingerprint;
			setSnapshot(data);
			setModel(data.compilerModel);
		}, () => {});
		return () => controller.abort();
	}, [url]);

	const compile = async (data: SubjectNotebookSnapshot, force: boolean, selected?: AgentModelRef) => {
		if (running.current || !data.rawEntries.length) return;
		if (!force && data.savedCompiled?.sourceFingerprint === data.sourceFingerprint) return;
		const key = JSON.stringify([data.sourceFingerprint, selected]);
		const previousError = failed.current.get(key);
		if (!force && previousError) { setError(previousError); return; }
		running.current = true;
		failed.current.delete(key);
		setCompiling(true);
		setError("");
		try {
			const response = await fetch(`${url}/compile`, {
				method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ force, model: selected }),
			});
			const result = await response.json().catch(() => null) as { error?: string; compiled?: CompiledSubjectNotebook } | null;
			if (!response.ok || !result?.compiled) {
				const message = typeof result?.error === "string" && result.error.trim() ? result.error : compileError;
				if (response.status >= 400 && response.status < 500 && ![408, 409, 429].includes(response.status)) {
					failed.current.set(key, message);
				}
				setError(message);
				return;
			}
			const compiled = result.compiled;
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

	const refresh = async (force: boolean, selected?: AgentModelRef) => {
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
			if (!force) setModel(data.compilerModel);
			void compile(data, force, force ? selected : data.compilerModel);
		} catch {
			if (ticket !== readTicket.current) return;
			setError(unknownError);
			setLoading(false);
		}
	};

	const copy = useCallback(async (markdown: string) => {
		setCopyStatus(await copyText(markdown) ? "Đã sao chép" : "Không sao chép được.");
	}, []);
	const openSource = useCallback(() => { setOpen(false); onOpenSource?.(); }, [onOpenSource]);
	const count = snapshot?.rawEntries.length;
	const guide = snapshot?.savedCompiled?.compiledMarkdown;
	return <>
		<Button type="button" size="sm" variant="outline" disabled={savingModel} onClick={() => {
			setPendingProvider(undefined);
			setTab("compiled"); setCopyStatus(""); setOpen(true); void refresh(false);
		}}><BookOpenIcon aria-hidden />Vở ghi môn học{count !== undefined ? ` (${count})` : ""}</Button>
		<HostDialog open={open} onClose={() => { setOpen(false); return "closed"; }} aria-labelledby={heading}
			backdropProps={{ className: "fixed inset-0 flex items-center justify-center bg-background/80" }}
			frame={<section className="lh-no-drag flex max-h-[85dvh] w-[min(92vw,69rem)] flex-col rounded-xl border bg-card shadow-xl" />}>
			<header className="space-y-3 border-b px-4 py-3">
				<div className="flex items-center justify-between gap-2">
					<h2 id={heading} className="truncate text-base font-medium">Vở ghi môn học · {subjectName}</h2>
					<Button type="button" size="sm" variant="ghost" onClick={() => setOpen(false)}>Đóng</Button>
				</div>
				<nav aria-label="Nội dung vở ghi môn học" className="flex flex-wrap gap-2">
					<Button type="button" size="sm" variant={tab === "compiled" ? "secondary" : "ghost"} aria-pressed={tab === "compiled"} onClick={() => setTab("compiled")}>Bản biên soạn</Button>
					<Button type="button" size="sm" variant={tab === "raw" ? "secondary" : "ghost"} aria-pressed={tab === "raw"} onClick={() => setTab("raw")}>Ghi chú gốc{count !== undefined ? ` (${count})` : ""}</Button>
				</nav>
				{tab === "compiled" && <div className="flex flex-wrap items-end gap-2">
					<NotebookModelFields studyMode={studyMode} model={model} pendingProvider={pendingProvider} disabled={compiling || loading || savingModel}
						onProviderChange={provider => { if (provider) setPendingProvider(provider); else void rememberModel(); }}
						onModelChange={next => void rememberModel(next)} />
					<Button type="button" size="sm" variant="outline" disabled={!count || compiling || loading || savingModel || pendingProvider !== undefined}
						onClick={() => void refresh(true, model)}>Biên soạn lại</Button>
					<Button type="button" size="sm" variant="outline" disabled={!guide} onClick={() => guide && void copy(guide)}>Sao chép</Button>
					<Button type="button" size="sm" variant="outline" disabled={!guide} onClick={() => guide && downloadFile(`${filename}-vo-ghi-bien-soan.md`, guide, "text/markdown;charset=utf-8")}>Xuất .md</Button>
				</div>}
			</header>
			<div className="min-h-0 flex-1 space-y-3 overflow-auto px-4 py-3">
				{error && (tab === "compiled" || !snapshot) && <div className="flex flex-wrap items-center gap-2 rounded-md border p-2">
					<p role="alert" className="text-sm text-destructive">{error}</p>
					<Button type="button" size="sm" variant="outline" disabled={loading || compiling || savingModel || pendingProvider !== undefined} onClick={() => void refresh(true, model)}>Thử lại</Button>
				</div>}
				{loading && !snapshot && <p role="status" className="text-sm text-muted-foreground">Đang tải vở ghi…</p>}
				{count === 0 && <p className="text-sm text-muted-foreground">Môn học này chưa có ghi chú nào. Ghi chú từ thẻ “Ghi vào vở” sẽ xuất hiện ở đây.</p>}
				{tab === "compiled" && count !== 0 && <>
					{compiling && <p role="status" className="rounded-md bg-muted px-3 py-2 text-sm text-muted-foreground">
						{guide ? "Đang tự động cập nhật bản biên soạn với ghi chú mới..." : "Đang biên soạn ghi chú theo chủ đề…"}
					</p>}
					{guide && <HostMarkdown text={guide} />}
				</>}
				{tab === "raw" && !!count && snapshot && <RawNotes entries={snapshot.rawEntries} subjectName={subjectName} filename={filename} copy={copy}
					onOpenSource={openSource} />}
				<span role="status" className="text-xs text-muted-foreground">{copyStatus}</span>
			</div>
		</HostDialog>
	</>;
}

function NotebookModelFields({ studyMode, model, pendingProvider, disabled, onProviderChange, onModelChange }: {
	studyMode: StudyMode; model?: AgentModelRef; pendingProvider?: string; disabled: boolean;
	onProviderChange: (provider: string) => void; onModelChange: (model: AgentModelRef) => void;
}) {
	const { catalog } = useModelCatalog();
	const fallback = subjectNotebookDefaultRoute(catalog, studyMode);
	const provider = pendingProvider ?? model?.provider ?? fallback?.model.provider ?? "";
	const modelId = pendingProvider === undefined ? (model?.id ?? fallback?.model.id ?? "") : "";
	const entries = catalog?.models ?? [];
	const providers = new Set(entries.map(entry => entry.provider));
	if (model) providers.add(model.provider);
	const ids = new Set(entries.filter(entry => entry.provider === provider).map(entry => entry.id));
	if (modelId) ids.add(modelId);
	const providerLabel = (id: string) => AUTH_PROVIDER_KEYS.find(entry => entry.id === id)?.label ?? id;
	const field = "h-8 max-w-full truncate rounded-md border bg-background px-2 text-sm";
	return <>
		<label className="grid min-w-0 gap-1 text-xs text-muted-foreground">
			Nhà cung cấp
			<select className={field} value={pendingProvider ?? model?.provider ?? ""} disabled={disabled}
				onChange={event => onProviderChange(event.currentTarget.value)}>
				<option value="">{fallback ? `Mặc định · ${providerLabel(fallback.model.provider)}` : "Mặc định theo chế độ học"}</option>
				{[...providers].map(id => <option key={id} value={id}>{providerLabel(id)}</option>)}
			</select>
		</label>
		<label className="grid min-w-0 gap-1 text-xs text-muted-foreground">
			Model biên soạn
			<select className={field} value={modelId} disabled={disabled || !provider}
				onChange={event => { if (event.currentTarget.value) onModelChange({ provider, id: event.currentTarget.value }); }}>
				<option value="" disabled>Chọn model</option>
				{[...ids].map(id => <option key={id} value={id}>{id}</option>)}
			</select>
		</label>
	</>;
}

const NoteCard = memo(function NoteCard({ entry, copy, onOpenSource }: {
	entry: SubjectNotebookEntry;
	copy: (markdown: string) => Promise<void>;
	onOpenSource: () => void;
}) {
	return <article className="space-y-2 rounded-lg border p-3 [content-visibility:auto] [contain-intrinsic-size:auto_120px]">
		<div className="flex flex-wrap items-baseline justify-between gap-2">
			<h4 className="font-medium">{entry.sessionOrder}. {entry.title}</h4>
			<Button type="button" size="sm" variant="ghost" onClick={() => void copy(formatNotebookNoteMarkdown(entry))}>Sao chép ghi chú</Button>
		</div>
		<Link href={`/chat/${encodeURIComponent(entry.sessionId)}`} onNavigate={onOpenSource} className="block text-xs text-muted-foreground underline">Từ: {entry.sessionTitle}</Link>
		<HostMarkdown text={entry.markdown} />
	</article>;
});

function normalizeNoteSearch(value: string) {
	return value.normalize("NFC").toLocaleLowerCase("vi");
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
	const deferredQuery = useDeferredValue(query);
	const [session, setSession] = useState("");
	const sessions = useMemo(() => [...new Map(entries.map(entry => [entry.sessionId, entry])).values()]
		.sort((a, b) => b.sessionCreatedAt.localeCompare(a.sessionCreatedAt) || a.sessionId.localeCompare(b.sessionId)), [entries]);
	const index = useMemo(() => entries.map(entry => ({ entry,
		search: [entry.title, entry.markdown, entry.sessionTitle].map(normalizeNoteSearch),
	})), [entries]);
	const activeSession = sessions.some(entry => entry.sessionId === session) ? session : "";
	const needle = normalizeNoteSearch(deferredQuery.trim());
	const visible = useMemo(() => index.flatMap(({ entry, search }) =>
		(!activeSession || entry.sessionId === activeSession) && search.some(value => value.includes(needle)) ? [entry] : []),
	[index, activeSession, needle]);
	const renderNote = (entry: SubjectNotebookEntry) => <NoteCard key={entry.id} entry={entry} copy={copy} onOpenSource={onOpenSource} />;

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
