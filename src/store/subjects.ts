import fs from "node:fs";
import path from "node:path";
import { SUBJECTS_FILE } from "../../config.ts";
import type { Subject } from "../core/contracts/subject.ts";
import type { SubjectStore } from "../core/ports.ts";
import { isStudyMode } from "../core/settings.ts";
import { writeFileAtomicSync } from "./atomic-write.ts";
import { createFileCache } from "./file-cache.ts";

interface Ledger {
	version: 1;
	subjects: Subject[];
	graphFingerprints?: Record<string, string>;
}

const cache = createFileCache<Ledger>();

function load(): Ledger {
	let text: string;
	try { text = fs.readFileSync(/* turbopackIgnore: true */ SUBJECTS_FILE, "utf8"); }
	catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return { version: 1, subjects: [] };
		throw error;
	}
	return parseSubjectLedger(text);
}

export function parseSubjectLedger(text: string): Ledger {
	const data = JSON.parse(text) as Ledger | null;
	if (data?.version !== 1 || !Array.isArray(data.subjects) || data.subjects.some((subject) => (
		!subject || typeof subject.id !== "string" || typeof subject.name !== "string" ||
		typeof subject.instructions !== "string" || !isStudyMode(subject.defaultStudyMode) ||
		typeof subject.createdAt !== "string" || typeof subject.updatedAt !== "string" ||
		!Array.isArray(subject.sources) || subject.sources.some((source) => !source ||
			typeof source.id !== "string" || typeof source.name !== "string" ||
			typeof source.path !== "string" || typeof source.addedAt !== "string")
	))) throw new Error("Invalid subjects.json or unsupported version");
	return data;
}

function read(): Ledger {
	// Mutations must surface a corrupt or unreadable file rather than rewrite it as empty.
	return cache.read(SUBJECTS_FILE, load) ?? load();
}

function write(ledger: Ledger): void {
	fs.mkdirSync(path.dirname(SUBJECTS_FILE), { recursive: true });
	cache.invalidate(SUBJECTS_FILE);
	writeFileAtomicSync(SUBJECTS_FILE, JSON.stringify(ledger, null, "\t") + "\n");
}

export const subjectStore: SubjectStore & {
	graphFingerprint(id: string): string | undefined;
	saveGraphFingerprint(id: string, fingerprint: string): void;
} = {
	list: () => structuredClone(read().subjects),
	get: (id) => structuredClone(read().subjects.find((subject) => subject.id === id) ?? null),
	save(subject) {
		const ledger = read();
		const subjects = [...ledger.subjects];
		const index = subjects.findIndex((entry) => entry.id === subject.id);
		if (index < 0) subjects.push(subject);
		else subjects[index] = subject;
		write({ ...ledger, subjects });
	},
	delete(id) {
		const ledger = read();
		const subjects = ledger.subjects.filter((subject) => subject.id !== id);
		if (subjects.length === ledger.subjects.length) return false;
		const graphFingerprints = { ...ledger.graphFingerprints };
		delete graphFingerprints[id];
		write({ ...ledger, subjects, graphFingerprints });
		return true;
	},
	graphFingerprint(id) {
		const fingerprint = read().graphFingerprints?.[id];
		return typeof fingerprint === "string" ? fingerprint : undefined;
	},
	saveGraphFingerprint(id, fingerprint) {
		const ledger = read();
		if (!ledger.subjects.some((subject) => subject.id === id) || ledger.graphFingerprints?.[id] === fingerprint) return;
		write({ ...ledger, graphFingerprints: { ...ledger.graphFingerprints, [id]: fingerprint } });
	},
};
