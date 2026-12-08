"use client";

import type { GraphSnapshot, SourceDirectory } from "@/src/core";

/** Keep the last good response across mounts. Identical responses preserve object identity. */
function createSnapshotReader<T>(url: string) {
	let current: T | undefined;
	let previousJson: string | undefined;
	let inFlight: Promise<T> | undefined;
	let dispatched = false;
	let generation = 0;
	function read(fresh = false): Promise<T> {
		if (inFlight && (!fresh || !dispatched)) return inFlight;
		// A write or SSE event can supersede a GET that was already sent.
		// Defer dispatch one microtask so subscribers to the same event share it.
		const version = ++generation;
		dispatched = false;
		inFlight = Promise.resolve().then(async () => {
			dispatched = true;
			const response = await fetch(url, { cache: "no-store" });
			if (!response.ok) throw new Error(`Could not read ${url} (HTTP ${response.status}).`);
			const json = await response.text();
			if (version !== generation) return inFlight ?? current ?? JSON.parse(json) as T;
			if (current === undefined || previousJson !== json) current = JSON.parse(json) as T;
			previousJson = json;
			return current;
		}).finally(() => {
			if (version === generation) inFlight = undefined;
		});
		return inFlight;
	}

	return { peek: () => current, read };
}

export const graphSnapshots = createSnapshotReader<GraphSnapshot>("/api/graph");
export const sourceSnapshots = createSnapshotReader<SourceDirectory>("/api/graph/sources");
