import fs from "node:fs";
import path from "node:path";
import { MISTAKES_FILE } from "../../config.ts";
import type { Mistake, MistakePatch } from "../core/contracts/mistake.ts";
import type { MistakeStore } from "../core/ports.ts";
import { emit } from "../core/events.ts";
import { writeFileAtomicSync } from "./atomic-write.ts";
import { createFileCache } from "./file-cache.ts";

type ScanEntry = { fingerprint: string; mistake?: Mistake };

export function parseMistakeLedger(text: string): Map<string, ScanEntry> {
	const entries = new Map<string, ScanEntry>();
	for (const line of text.split("\n")) {
		if (!line.trim()) continue;
		const entry = JSON.parse(line) as ScanEntry | null;
		if (!entry || typeof entry.fingerprint !== "string" || !entry.fingerprint || entries.has(entry.fingerprint)
			|| (entry.mistake !== undefined && typeof entry.mistake?.id !== "string")) {
			throw new Error("Invalid mistakes.jsonl entry");
		}
		entries.set(entry.fingerprint, entry);
	}
	return entries;
}

export function createMistakeStore(file: string): MistakeStore {
	const cache = createFileCache<Map<string, ScanEntry>>();

	function load() {
		let text: string;
		try { text = fs.readFileSync(/* turbopackIgnore: true */ file, "utf8"); }
		catch (error) {
			if ((error as NodeJS.ErrnoException).code === "ENOENT") return new Map<string, ScanEntry>();
			throw error;
		}
		return parseMistakeLedger(text);
	}

	const read = () => cache.read(file, load) ?? load();
	function write(entries: ReadonlyMap<string, ScanEntry>) {
		fs.mkdirSync(path.dirname(file), { recursive: true });
		const text = [...entries.values()].map((entry) => JSON.stringify(entry) + "\n").join("");
		cache.invalidate(file);
		writeFileAtomicSync(file, text);
	}

	function change(id: string, patch: (mistake: Mistake) => Partial<Mistake>) {
		const entries = new Map(read());
		for (const [fingerprint, { mistake }] of entries) {
			if (mistake?.id !== id) continue;
			const updated = { ...mistake, ...patch(mistake), updatedAt: new Date().toISOString() };
			entries.set(fingerprint, { fingerprint, mistake: updated });
			write(entries);
			emit("mistakes-changed", {});
			return updated;
		}
		return null;
	}

	return {
		list: () => structuredClone([...read().values()].flatMap(({ mistake }) => mistake ? [mistake] : [])),
		get(id) {
			for (const { mistake } of read().values()) if (mistake?.id === id) return structuredClone(mistake);
			return null;
		},
		scanned: () => new Set(read().keys()),
		recordScan(batch) {
			const entries = new Map(read());
			const before = entries.size;
			let created = 0;
			for (const entry of batch) {
				if (entries.has(entry.fingerprint)) continue;
				entries.set(entry.fingerprint, entry);
				if (entry.mistake) created++;
			}
			if (entries.size !== before) write(entries);
			if (created) emit("mistakes-changed", {});
			return created;
		},
		update(id: string, patch: MistakePatch) {
			return change(id, () => patch);
		},
		recordReview(id, result) {
			return change(id, mistake => ({
				status: result.passed ? "resolved" : "open",
				review: { ...result, attempts: (mistake.review?.attempts ?? 0) + 1 },
			}));
		},
		delete(id) {
			const entries = new Map(read());
			for (const [fingerprint, { mistake }] of entries) {
				if (mistake?.id !== id) continue;
				entries.set(fingerprint, { fingerprint });
				write(entries);
				emit("mistakes-changed", {});
				return true;
			}
			return false;
		},
	};
}

export const mistakeStore = createMistakeStore(MISTAKES_FILE);
