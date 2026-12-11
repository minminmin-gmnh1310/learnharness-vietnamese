import path from "node:path";
import type { NotesSource } from "../core/contracts/graph.ts";
import type { Subject } from "../core/contracts/subject.ts";
import type { GraphSubjectResolver } from "../core/subject-clusters.ts";
import { stores } from "./stores.ts";

/** Compare stored identities only. Browser uploads carry relative labels;
 * don't guess a relationship based on a shared filename. */
export function subjectFileKey(file: string): string {
	if (/^(?:[a-z]:[\\/]|[\\/]{2}[^\\/])/i.test(file)) {
		const value = file.replaceAll("/", "\\").replace(/^\\\\\?\\UNC\\/i, "\\\\").replace(/^\\\\\?\\/, "");
		return path.win32.normalize(value).toLowerCase();
	}
	return path.posix.normalize(file);
}

export function subjectSourceIndex(subjects: readonly Subject[], files: readonly NotesSource[]) {
	const byPath = new Map<string, Set<string>>();
	const byId = new Map<string, Set<string>>();
	for (const subject of subjects) for (const source of subject.sources) {
		const key = subjectFileKey(source.path);
		const ids = byPath.get(key) ?? new Set<string>();
		ids.add(subject.id);
		byPath.set(key, ids);
		if (source.id.startsWith("src_")) {
			const imported = byId.get(source.id) ?? new Set<string>();
			imported.add(subject.id);
			byId.set(source.id, imported);
		}
	}
	for (const source of files) {
		const ids = byPath.get(subjectFileKey(source.filePath));
		if (ids) byId.set(source.id, new Set([...(byId.get(source.id) ?? []), ...ids]));
	}
	return { byPath, byId };
}

export function graphSubjectResolver(files = stores.graphStore.readSources()): GraphSubjectResolver | undefined {
	const subjects = stores.subjectStore.list();
	if (!subjects.length) return undefined;
	const names = new Map(subjects.map(({ id, name }) => [id, name]));
	const { byId } = subjectSourceIndex(subjects, files);
	const owners = new Map<string, string[]>();
	return {
		names,
		subjectsForSource(sourceId) {
			if (!owners.has(sourceId)) {
				const subjectId = stores.chatStore.getChatSourceMetadata(sourceId)?.subjectId;
				owners.set(sourceId, [...(subjectId ? [subjectId] : []), ...(byId.get(sourceId) ?? [])]);
			}
			return owners.get(sourceId)!;
		},
	};
}

export function subjectGraphSourceIds(source: { chatId: string } | { filePath?: string; sourceId?: string; subjectId?: string }): ReadonlySet<string> | undefined {
	const subjects = stores.subjectStore.list();
	if (!subjects.length) return undefined;
	const { byPath, byId } = subjectSourceIndex(subjects, stores.graphStore.readSources());
	const selected = "chatId" in source ? stores.chatStore.getChatSourceMetadata(source.chatId)?.subjectId : source.subjectId;
	const matching = new Set<string>();
	if (selected && subjects.some(({ id }) => id === selected)) matching.add(selected);
	else if (!selected && !("chatId" in source)) {
		if (source.filePath) for (const id of byPath.get(subjectFileKey(source.filePath)) ?? []) matching.add(id);
		if (source.sourceId) for (const id of byId.get(source.sourceId) ?? []) matching.add(id);
	}
	if (!matching.size) return undefined;
	const ids = new Set<string>();
	for (const chat of stores.chatStore.listChats()) if (chat.subjectId && matching.has(chat.subjectId)) ids.add(chat.id);
	for (const [id, owners] of byId) if ([...owners].some((owner) => matching.has(owner))) ids.add(id);
	return ids;
}

export function subjectGraphSources(id: string): ReadonlySet<string> | undefined {
	return subjectGraphSourceIds({ subjectId: id });
}
