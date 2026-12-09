"use client";

import type { GraphSnapshot, SourceDirectory } from "@/src/core";

type SnapshotRequest<T> = {
	controller: AbortController;
	promise: Promise<T>;
	dispatched: boolean;
	unscoped: boolean;
	readers: Map<AbortSignal, () => void>;
};

/** Keep the last good response across mounts. Identical responses preserve object identity. */
export function createSnapshotReader<T>(url: string) {
	let current: T | undefined;
	let previousJson: string | undefined;
	let inFlight: SnapshotRequest<T> | undefined;
	let generation = 0;
	const listeners = new Set<(snapshot: T) => void>();

	function join(request: SnapshotRequest<T>, signal?: AbortSignal): Promise<T> {
		if (!signal) request.unscoped = true;
		else if (!request.readers.has(signal)) {
			const release = () => {
				request.readers.delete(signal);
				if (request.readers.size || request.unscoped) return;
				if (inFlight === request) inFlight = undefined;
				request.controller.abort();
			};
			request.readers.set(signal, release);
			signal.addEventListener("abort", release, { once: true });
		}
		return request.promise;
	}

	function read(fresh = false, signal?: AbortSignal): Promise<T> {
		if (signal?.aborted) return Promise.reject(signal.reason);
		if (inFlight && (!fresh || !inFlight.dispatched)) return join(inFlight, signal);
		// A write or SSE event can supersede a GET that was already sent.
		// Defer dispatch one microtask so subscribers to the same event share it.
		const version = ++generation;
		const controller = new AbortController();
		const request: SnapshotRequest<T> = {
			controller,
			dispatched: false,
			unscoped: false,
			readers: new Map(),
			promise: Promise.resolve().then(async () => {
				controller.signal.throwIfAborted();
				request.dispatched = true;
				const response = await fetch(url, { cache: "no-store", signal: controller.signal });
				if (!response.ok) throw new Error(`Could not read ${url} (HTTP ${response.status}).`);
				const json = await response.text();
				controller.signal.throwIfAborted();
				if (version !== generation) return inFlight?.promise ?? current ?? JSON.parse(json) as T;
				if (current === undefined || previousJson !== json) {
					current = JSON.parse(json) as T;
					for (const listener of listeners) listener(current);
				}
				previousJson = json;
				return current;
			}).finally(() => {
				if (inFlight === request) inFlight = undefined;
				for (const [reader, release] of request.readers) reader.removeEventListener("abort", release);
				request.readers.clear();
			}),
		};
		inFlight = request;
		return join(request, signal);
	}

	return { peek: () => current, read, subscribe(listener: (snapshot: T) => void) {
		listeners.add(listener);
		return () => { listeners.delete(listener); };
	} };
}

export const graphSnapshots = createSnapshotReader<GraphSnapshot>("/api/graph");
export const sourceSnapshots = createSnapshotReader<SourceDirectory>("/api/graph/sources");

export async function refreshGraphSnapshots(): Promise<void> {
	await Promise.allSettled([graphSnapshots.read(true), sourceSnapshots.read(true)]);
}
