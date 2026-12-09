"use client";

import { useState } from "react";
import { FolderIcon } from "lucide-react";
import { filePathLabel, type StudyMode, type Subject } from "@/src/core";
import { Button } from "@/components/ui/button";
import { HostDialog } from "@/components/host-dialog";
import { assignSubject, useSubjectAssignments, useSubjects } from "@/components/subject-snapshot";

export const UNASSIGNED_SUBJECT = "Chưa phân môn";

export function SubjectSelect({ subjects, value, onChange, label = "Môn học", emptyLabel = UNASSIGNED_SUBJECT, disabled }: {
	subjects: readonly Subject[];
	value: string | null;
	onChange: (id: string | null) => void;
	label?: string;
	emptyLabel?: string;
	disabled?: boolean;
}) {
	return (
		<select aria-label={label} value={value ?? ""} disabled={disabled} onChange={(event) => onChange(event.currentTarget.value || null)}
			className="lh-no-drag max-w-48 truncate rounded-md border border-border/60 bg-background px-2 py-0.5 text-xs text-foreground disabled:opacity-50">
			<option value="">{emptyLabel}</option>
			{subjects.map((subject) => <option key={subject.id} value={subject.id}>{subject.name}</option>)}
		</select>
	);
}

export function useNewSessionSubject(subjects: readonly Subject[], defaultStudyMode: StudyMode) {
	const [selectedId, setSelectedId] = useState<string | null>(null);
	const [modeOverride, setStudyMode] = useState<StudyMode>();
	const subject = subjects.find(({ id }) => id === selectedId);
	return {
		subjectId: subject?.id,
		studyMode: modeOverride ?? subject?.defaultStudyMode ?? defaultStudyMode,
		setStudyMode,
		setSubjectId: (id: string | null) => {
			setSelectedId(id);
			setStudyMode(undefined);
		},
	};
}

export function SubjectSourceList({ sources, onRemove }: {
	sources: readonly { name?: string; path: string }[];
	onRemove?: (path: string) => void;
}) {
	if (!sources.length) return <p className="text-xs text-muted-foreground">Chưa có tài liệu dùng chung.</p>;
	return (
		<ul className="grid gap-1">
			{sources.map(({ name, path }) => (
				<li key={path} className="flex min-w-0 items-center gap-2 rounded-md border px-2 py-1.5 text-sm">
					<div className="min-w-0 flex-1">
						<p className="truncate">{name ?? filePathLabel(path)}</p>
						<p title={path} className="truncate text-xs text-muted-foreground">{path}</p>
					</div>
					{onRemove && <Button type="button" size="sm" variant="ghost" onClick={() => onRemove(path)} aria-label={`Gỡ ${name ?? path}`}>Gỡ</Button>}
				</li>
			))}
		</ul>
	);
}

export function SessionSubjectPill({ chatId, initialSubjectId }: { chatId: string; initialSubjectId: string | null }) {
	const subjects = useSubjects();
	const assignment = useSubjectAssignments().get(chatId);
	const subject = subjects.find(({ id }) => id === (assignment ? assignment.subjectId : initialSubjectId));
	const [open, setOpen] = useState(false);
	const [error, setError] = useState("");
	const label = subject ? `${subject.name} · ${subject.sources.length} tài liệu` : UNASSIGNED_SUBJECT;
	return (
		<>
			<button type="button" aria-haspopup="dialog" aria-expanded={open} title={label} onClick={() => { setError(""); setOpen(true); }}
				className="lh-no-drag flex max-w-[35%] shrink-0 items-center gap-1 rounded-full border px-2 py-0.5 text-xs text-muted-foreground hover:bg-accent hover:text-foreground">
				<FolderIcon aria-hidden className="size-3 shrink-0" /><span className="truncate">{label}</span>
			</button>
			<HostDialog open={open} onClose={() => { setOpen(false); return "closed"; }} aria-label="Môn học của phiên"
				backdropProps={{ className: "fixed inset-0 flex items-center justify-center bg-background/80" }}
				frame={<section className="lh-no-drag grid max-h-[80dvh] w-[min(28rem,calc(100vw-2rem))] gap-3 overflow-auto rounded-xl border bg-card p-4 shadow-xl" />}>
				<h2 className="font-medium">{subject?.name ?? UNASSIGNED_SUBJECT}</h2>
				<div className="flex flex-wrap items-center justify-between gap-2 text-sm">
					<span>Chuyển môn học</span>
					<SubjectSelect subjects={subjects} value={subject?.id ?? null} disabled={assignment?.pending} onChange={(id) => {
						setError("");
						void assignSubject(chatId, id).catch(() => setError("Không chuyển được môn học. Hãy thử lại."));
					}} />
				</div>
				<h3 className="text-sm font-medium">Tài liệu dùng chung</h3>
				<SubjectSourceList sources={subject?.sources ?? []} />
				{error && <p role="alert" className="text-sm text-destructive">{error}</p>}
				<Button variant="outline" className="justify-self-end" onClick={() => setOpen(false)}>Đóng</Button>
			</HostDialog>
		</>
	);
}
