import fs from "node:fs";

/** Cache synchronous reads within the store owner. Callers invalidate before writes. */
export function createFileCache<T>() {
	const entries = new Map<string, { mtimeMs: number; size: number; value: T }>();
	return {
		read(file: string, load: () => T): T | undefined {
			try {
				const stat = fs.statSync(file, { throwIfNoEntry: false });
				if (!stat) {
					entries.delete(file);
					return undefined;
				}
				const cached = entries.get(file);
				if (cached?.mtimeMs === stat.mtimeMs && cached.size === stat.size) return cached.value;
				const value = load();
				entries.set(file, { mtimeMs: stat.mtimeMs, size: stat.size, value });
				return value;
			} catch {
				entries.delete(file);
				return undefined;
			}
		},
		invalidate(file: string): void {
			entries.delete(file);
		},
	};
}
