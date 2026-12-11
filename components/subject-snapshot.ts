"use client";

import { useEffect, useSyncExternalStore } from "react";
import type { StudyMode, Subject } from "@/src/core";

const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
	listeners.add(listener);
	return () => { listeners.delete(listener); };
};
const publish = () => { for (const listener of listeners) listener(); };
const EMPTY_SUBJECTS: readonly Subject[] = [];
let subjects = EMPTY_SUBJECTS;
let pending: Promise<void> | undefined;
let loadedAt = 0;
let revision = 0;

/** Keep the last good list when navigating between the sidebar, Home and Chat. */
function loadSubjects() {
	if (pending || Date.now() - loadedAt < 30_000) return;
	const version = revision;
	pending = fetch("/api/subjects", { cache: "no-store" }).then(async (response) => {
		if (!response.ok) return;
		const data = await response.json() as { subjects: Subject[] };
		if (version !== revision || !Array.isArray(data.subjects)) return;
		loadedAt = Date.now();
		subjects = data.subjects;
		publish();
	}).catch(() => { /* A later mount or focus can retry. */ }).finally(() => {
		pending = undefined;
		if (version !== revision) loadSubjects();
	});
}

export function useSubjects() {
	useEffect(() => {
		const refresh = () => loadSubjects();
		refresh();
		window.addEventListener("focus", refresh);
		return () => window.removeEventListener("focus", refresh);
	}, []);
	return useSyncExternalStore(subscribe, () => subjects, () => EMPTY_SUBJECTS);
}

interface SubjectDraft {
	name: string;
	instructions: string;
	defaultStudyMode: StudyMode;
	sources?: Array<{ path: string; name?: string }>;
}

export async function saveSubjectDraft(id: string | undefined, draft: SubjectDraft): Promise<Subject> {
	const response = await fetch(id ? `/api/subjects/${encodeURIComponent(id)}` : "/api/subjects", {
		method: id ? "PATCH" : "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify(draft),
	});
	if (!response.ok) throw new Error("Không lưu được môn học. Hãy kiểm tra thông tin và quyền truy cập tài liệu.");
	const { subject } = await response.json() as { subject: Subject };
	const renamed = subjects.some((current) => current.id === subject.id && current.name !== subject.name);
	revision++;
	subjects = subjects.some(({ id }) => id === subject.id)
		? subjects.map((current) => current.id === subject.id ? subject : current)
		: [...subjects, subject];
	publish();
	if (renamed || draft.sources !== undefined) window.dispatchEvent(new window.Event(SUBJECT_MEMBERSHIP_CHANGED));
	return subject;
}

export const SUBJECT_MEMBERSHIP_CHANGED = "lh:subject-membership-changed";

export async function deleteSubject(id: string) {
	const response = await fetch(`/api/subjects/${encodeURIComponent(id)}`, { method: "DELETE" });
	if (!response.ok) throw new Error("Không xóa được môn học. Hãy thử lại.");
	revision++;
	subjects = subjects.filter((subject) => subject.id !== id);
	publish();
	window.dispatchEvent(new Event(SUBJECT_MEMBERSHIP_CHANGED));
}

interface Assignment {
	subjectId: string | null;
	pending: boolean;
}

const EMPTY_ASSIGNMENTS: ReadonlyMap<string, Assignment> = new Map();
let assignments = EMPTY_ASSIGNMENTS;

export function useSubjectAssignments() {
	return useSyncExternalStore(subscribe, () => assignments, () => EMPTY_ASSIGNMENTS);
}

function setAssignment(chatId: string, assignment?: Assignment) {
	const next = new Map(assignments);
	if (assignment) next.set(chatId, assignment);
	else next.delete(chatId);
	assignments = next;
	publish();
}

export async function assignSubject(chatId: string, subjectId: string | null) {
	const previous = assignments.get(chatId);
	if (previous?.pending) return;
	setAssignment(chatId, { subjectId, pending: true });
	try {
		const response = await fetch(`/api/chats/${encodeURIComponent(chatId)}/settings`, {
			method: "PUT",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ subjectId }),
		});
		if (!response.ok) throw new Error("Không chuyển được môn học. Hãy thử lại.");
		setAssignment(chatId, { subjectId, pending: false });
		window.dispatchEvent(new Event(SUBJECT_MEMBERSHIP_CHANGED));
	} catch (error) {
		setAssignment(chatId, previous);
		throw error;
	}
}

export function subjectDraftHref(id: string) {
	return `/chat/new?${new URLSearchParams({ subjectId: id })}`;
}
