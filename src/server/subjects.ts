import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { resolvePolicy } from "../agent/tools/file-access.ts";
import { resolveSourcePath } from "../agent/tools/fs-shared.ts";
import type { Subject, SubjectSource } from "../core/contracts/subject.ts";
import { DEFAULT_STUDY_MODE, isStudyMode } from "../core/settings.ts";
import { stores } from "./stores.ts";

type Result<T> = { ok: true; value: T } | { ok: false; status: 400 | 404; error: string };

const MAX_SOURCES = 32;
const MAX_PATH_LENGTH = 1024;
const MAX_NAME_LENGTH = 120;
const MAX_INSTRUCTIONS_LENGTH = 4000;
const SOURCE_EXTENSION = /\.(?:md|pdf|txt|tex)$/i;
const CONTROL = /[\u0000-\u001f\u007f]/;

function bad(error: string): Result<never> {
	return { ok: false, status: 400, error };
}

export function resolveSubjectAssignment(value: unknown): Result<Subject | null | undefined> {
	if (value === undefined || value === null) return { ok: true, value };
	if (typeof value !== "string" || !/^[A-Za-z0-9_-]+$/.test(value)) {
		return bad("subjectId must identify a subject or be null");
	}
	const subject = stores.subjectStore.get(value);
	return subject
		? { ok: true, value: subject }
		: { ok: false, status: 404, error: "Subject not found" };
}

function asRecord(value: unknown): Record<string, unknown> | null {
	return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function validName(value: unknown): value is string {
	return typeof value === "string" && value.trim().length > 0 && value.trim().length <= MAX_NAME_LENGTH && !CONTROL.test(value);
}

function pathKey(file: string): string {
	return path.normalize(file);
}

function parseSources(value: unknown, previous: SubjectSource[], now: string): Result<SubjectSource[]> {
	if (!Array.isArray(value) || value.length > MAX_SOURCES) return bad(`sources must be an array of at most ${MAX_SOURCES} files`);
	if (value.length === 0) return { ok: true, value: [] };
	const existing = new Map(previous.map((source) => [pathKey(source.path), source]));
	const result = new Map<string, SubjectSource>();
	try {
		const policy = resolvePolicy();
		for (const [index, entry] of value.entries()) {
			const raw = asRecord(entry);
			const input = raw?.path;
			if (typeof input !== "string" || !input.trim() || input.length > MAX_PATH_LENGTH || CONTROL.test(input) || !SOURCE_EXTENSION.test(input.trim())) {
				return bad(`Source ${index + 1} must have a non-empty .md, .pdf, .txt or .tex path`);
			}
			if (raw?.name !== undefined && !validName(raw.name)) return bad(`Invalid name for source ${index + 1}`);
			const file = resolveSourcePath(input.trim(), policy);
			if (file.length > MAX_PATH_LENGTH || !SOURCE_EXTENSION.test(file) ||
				(process.platform === "win32" && path.basename(file).includes(":")) ||
				!fs.statSync(/* turbopackIgnore: true */ file).isFile()) return bad(`Source ${index + 1} must resolve to a supported regular file`);
			fs.accessSync(/* turbopackIgnore: true */ file, fs.constants.R_OK);
			const key = pathKey(file);
			if (result.has(key)) continue;
			const prior = existing.get(key);
			result.set(key, {
				id: prior?.id ?? `file_${randomUUID()}`,
				name: typeof raw?.name === "string" ? raw.name.trim() : prior?.name ?? path.basename(file),
				path: file,
				addedAt: prior?.addedAt ?? now,
			});
		}
	} catch {
		return bad("A source is unavailable or outside the configured file-access permissions");
	}
	return { ok: true, value: [...result.values()] };
}

export function saveSubject(body: unknown, previous?: Subject): Result<Subject> {
	const raw = asRecord(body);
	if (!raw) return bad("Invalid JSON body");
	const name = raw.name === undefined ? previous?.name : raw.name;
	if (!validName(name)) return bad(`name must be 1–${MAX_NAME_LENGTH} characters`);
	const instructions = raw.instructions === undefined ? previous?.instructions ?? "" : raw.instructions;
	if (typeof instructions !== "string" || instructions.length > MAX_INSTRUCTIONS_LENGTH) {
		return bad(`instructions must be a string of at most ${MAX_INSTRUCTIONS_LENGTH} characters`);
	}
	const defaultStudyMode = raw.defaultStudyMode === undefined ? previous?.defaultStudyMode ?? DEFAULT_STUDY_MODE : raw.defaultStudyMode;
	if (!isStudyMode(defaultStudyMode)) return bad("defaultStudyMode must be fast, balanced, or deep");

	const now = new Date().toISOString();
	const retainedSources = previous?.sources ?? [];
	const sources = raw.sources === undefined ? { ok: true as const, value: retainedSources } : parseSources(raw.sources, retainedSources, now);
	if (!sources.ok) return sources;
	const subject: Subject = {
		id: previous?.id ?? `sub_${randomUUID()}`,
		name: name.trim(),
		instructions: instructions.trim(),
		defaultStudyMode,
		sources: sources.value,
		createdAt: previous?.createdAt ?? now,
		updatedAt: now,
	};
	stores.subjectStore.save(subject);
	return { ok: true, value: subject };
}
