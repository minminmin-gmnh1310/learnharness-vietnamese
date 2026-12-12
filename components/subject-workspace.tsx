"use client";

import { useRef, useState, type FormEvent } from "react";
import { PaperclipIcon, WaypointsIcon } from "lucide-react";
import { DEFAULT_STUDY_MODE, type StudyMode, type Subject, type SubjectGraphSyncSummary } from "@/src/core";
import { pathsForFiles } from "@/components/attach-files-button";
import { HostDialog } from "@/components/host-dialog";
import { refreshGraphSnapshots } from "@/components/graph-snapshots";
import { StudyModeSelect } from "@/components/study-mode-control";
import { SubjectSourceList } from "@/components/subject-controls";
import { SubjectNotebook } from "@/components/subject-notebook";
import { deleteSubject, saveSubjectDraft } from "@/components/subject-snapshot";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

export function SubjectWorkspace({ subject, onClose, onStart }: {
	subject?: Subject;
	onClose: () => void;
	onStart: (id: string) => void;
}) {
	const [name, setName] = useState(subject?.name ?? "");
	const [instructions, setInstructions] = useState(subject?.instructions ?? "");
	const [mode, setMode] = useState<StudyMode>(subject?.defaultStudyMode ?? DEFAULT_STUDY_MODE);
	const [sources, setSources] = useState<readonly { path: string; name?: string }[]>(subject?.sources ?? []);
	const [confirmDelete, setConfirmDelete] = useState(false);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState("");
	const saving = useRef(false);
	const syncInFlight = useRef(false);
	const [syncing, setSyncing] = useState(false);
	const [syncSummary, setSyncSummary] = useState<SubjectGraphSyncSummary>();
	const [syncError, setSyncError] = useState("");
	const picker = useRef<HTMLInputElement>(null);
	const heading = subject ? "Cài đặt môn học" : "Tạo môn học";
	const originalSources = subject?.sources ?? [];
	const sourcesChanged = originalSources.length !== sources.length || originalSources.some((source, index) => source.path !== sources[index]?.path);

	const addFiles = (files: FileList) => {
		const { paths, skipped } = pathsForFiles(files, (file) => window.lh?.getPathForFile?.(file) ?? "");
		const supported = paths.filter((path) => /\.(md|pdf|txt|tex)$/i.test(path));
		setSources((previous) => {
			const next = new Map(previous.map((source) => [source.path, source]));
			for (const path of supported) if (!next.has(path)) next.set(path, { path });
			return [...next.values()];
		});
		setError(skipped ? "Hãy dùng ứng dụng desktop để thêm tài liệu từ máy." : supported.length !== paths.length ? "Chỉ hỗ trợ tài liệu .md, .pdf, .txt và .tex." : "");
	};

	const run = async (operation: () => Promise<void>) => {
		if (saving.current) return;
		saving.current = true;
		setBusy(true);
		setError("");
		try {
			await operation();
			onClose();
		} catch (failure) {
			setError(failure instanceof Error ? failure.message : "Không thực hiện được thao tác. Hãy thử lại.");
		} finally {
			saving.current = false;
			setBusy(false);
		}
	};

	const save = (event: FormEvent<HTMLFormElement>) => {
		event.preventDefault();
		void run(async () => {
			await saveSubjectDraft(subject?.id, {
				name: name.trim(), instructions, defaultStudyMode: mode,
				...(sourcesChanged ? { sources: sources.map(({ path, name }) => ({ path, name })) } : {}),
			});
		});
	};

	const syncGraph = async () => {
		if (!subject || syncInFlight.current) return;
		syncInFlight.current = true;
		setSyncing(true);
		setSyncError("");
		setSyncSummary(undefined);
		try {
			const response = await fetch(`/api/subjects/${encodeURIComponent(subject.id)}/sync-graph`, { method: "POST" });
			const data = await response.json().catch(() => null) as { summary?: SubjectGraphSyncSummary; error?: string } | null;
			if (!response.ok || !data?.summary) {
				throw new Error(typeof data?.error === "string" && data.error.trim() ? data.error : "Không đồng bộ được Graph. Hãy thử lại.");
			}
			await refreshGraphSnapshots();
			setSyncSummary(data.summary);
		} catch (failure) {
			setSyncError(failure instanceof Error ? failure.message : "Không đồng bộ được Graph. Hãy thử lại.");
		} finally {
			syncInFlight.current = false;
			setSyncing(false);
		}
	};
	const skippedFiles = syncSummary?.skippedFiles.filter(({ reason }) => reason !== "unchanged") ?? [];

	return (
		<HostDialog open onClose={() => {
			if (saving.current) return "blocked";
			if (confirmDelete) { setConfirmDelete(false); setError(""); return "handled-without-close"; }
			onClose();
			return "closed";
		}} aria-label={confirmDelete ? "Xóa môn học" : heading}
			backdropProps={{ className: "fixed inset-0 flex items-center justify-center bg-background/80" }}
			frame={<section className="lh-no-drag max-h-[85dvh] w-[min(34rem,calc(100vw-2rem))] overflow-auto rounded-xl border bg-card p-4 shadow-xl" />}>
			{confirmDelete && subject ? (
				<div className="grid gap-3">
					<h2 className="text-base font-medium">Xóa môn học “{subject.name}”?</h2>
					<p className="text-sm text-muted-foreground">Các phiên sẽ chuyển về “Chưa phân môn”. Lịch sử chat và các nút trong Knowledge Graph được giữ lại.</p>
					{error && <p role="alert" className="text-sm text-destructive">{error}</p>}
					<div className="flex justify-end gap-2">
						<Button variant="outline" disabled={busy} onClick={() => { setConfirmDelete(false); setError(""); }}>Hủy</Button>
						<Button variant="destructive" disabled={busy} onClick={() => void run(() => deleteSubject(subject.id))}>Xóa môn học</Button>
					</div>
				</div>
			) : (
				<form onSubmit={save} className="grid gap-3">
					<h2 className="text-base font-medium">{heading}</h2>
					{subject && (
						<div className="grid gap-1.5 border-b pb-2">
							<div className="flex flex-wrap items-center gap-2">
								<Button type="button" size="sm" variant="outline" disabled={busy || syncing || sourcesChanged} onClick={() => void syncGraph()}>
									<WaypointsIcon aria-hidden />Trích xuất &amp; nối Graph
								</Button>
								<SubjectNotebook key={subject.id} subjectId={subject.id} subjectName={subject.name} studyMode={subject.defaultStudyMode} onOpenSource={onClose} />
								<Button type="button" variant="outline" disabled={busy} onClick={() => { onClose(); onStart(subject.id); }}>Bắt đầu chat mới trong môn này</Button>
							</div>
							{sourcesChanged && <p className="text-xs text-muted-foreground">Lưu thay đổi tài liệu trước khi đồng bộ.</p>}
							{syncing && <p role="status" className="text-xs text-muted-foreground">Đang trích xuất và nối Graph môn học...</p>}
							{syncError && <p role="alert" className="text-xs text-destructive">{syncError}</p>}
							{syncSummary && <p role="status" className="text-xs text-muted-foreground">
								{syncSummary.extractedSessions} phiên, {syncSummary.importedSources} tệp · {syncSummary.addedNodes} nút mới, {syncSummary.addedChains} liên kết mới, {syncSummary.mergedDuplicates} nút trùng đã gộp.
							</p>}
							{syncSummary && (skippedFiles.length > 0 || syncSummary.issues.length > 0) && <details className="text-xs text-muted-foreground">
								<summary>{skippedFiles.length} tệp bỏ qua · {syncSummary.issues.length} mục cần kiểm tra</summary>
								<ul className="mt-1 space-y-1 break-words">
									{skippedFiles.map(({ path, error }) => <li key={path}>{path} · {error}</li>)}
									{syncSummary.issues.map(({ sessionId, error }, index) => <li key={index}>{sessionId && `${sessionId} · `}{error}</li>)}
								</ul>
							</details>}
						</div>
					)}
					<fieldset disabled={busy} className="grid min-w-0 gap-3">
						<label className="grid gap-1 text-sm">Tên môn học
							<Input value={name} onChange={(event) => setName(event.currentTarget.value)} maxLength={120} required />
						</label>
						<label className="grid gap-1 text-sm">Hướng dẫn / Bộ nhớ riêng của môn
							<textarea value={instructions} onChange={(event) => setInstructions(event.currentTarget.value)} maxLength={4000} rows={4}
								className="w-full resize-y rounded-md border bg-background px-2 py-1.5 text-sm" />
						</label>
						<label className="flex flex-wrap items-center justify-between gap-2 text-sm">Chế độ học mặc định
							<StudyModeSelect label="Chế độ học mặc định" value={mode} onChange={setMode} />
						</label>
						<div className="grid gap-2 rounded-lg border border-dashed p-2" onDragOver={(event) => { event.preventDefault(); event.stopPropagation(); }}
							onDrop={(event) => { event.preventDefault(); event.stopPropagation(); if (!busy) addFiles(event.dataTransfer.files); }}>
							<div className="flex flex-wrap items-center justify-between gap-2">
								<h3 className="text-sm font-medium">Tài liệu dùng chung</h3>
								<Button type="button" size="sm" variant="outline" onClick={() => picker.current?.click()}><PaperclipIcon aria-hidden />Thêm tài liệu</Button>
							</div>
							<input ref={picker} type="file" hidden accept=".md,.pdf,.txt,.tex" multiple onChange={(event) => {
								if (event.currentTarget.files) addFiles(event.currentTarget.files);
								event.currentTarget.value = "";
							}} />
							<p className="text-xs text-muted-foreground">Kéo thả tệp .md, .pdf, .txt hoặc .tex vào đây.</p>
							<div className="max-h-[260px] overflow-y-auto">
								<SubjectSourceList sources={sources} onRemove={(path) => setSources((previous) => previous.filter((source) => source.path !== path))} />
							</div>
						</div>
					</fieldset>
					{error && <p role="alert" className="text-sm text-destructive">{error}</p>}
					<div className="flex flex-wrap justify-end gap-2">
						<Button type="button" variant="outline" disabled={busy} onClick={onClose}>Hủy</Button>
						<Button type="submit" disabled={busy || !name.trim()}>{subject ? "Lưu thay đổi" : "Tạo môn học"}</Button>
					</div>
					{subject && (
						<div className="flex justify-end border-t pt-2">
							<Button type="button" variant="ghost" className="text-destructive" disabled={busy} onClick={() => { setError(""); setConfirmDelete(true); }}>Xóa môn học</Button>
						</div>
					)}
				</form>
			)}
		</HostDialog>
	);
}
