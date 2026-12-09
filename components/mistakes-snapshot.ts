"use client";

import { useEffect, useSyncExternalStore } from "react";
import type { MistakePatch, MistakesSnapshot } from "@/src/core";
import { createSnapshotReader } from "@/components/graph-snapshots";
import { useServerEvent, useServerResync } from "@/components/server-events";

const reader = createSnapshotReader<MistakesSnapshot>("/api/mistakes");
const initial: { data?: MistakesSnapshot; failed: boolean } = { failed: false };
let state = initial;
let request: Promise<void> | undefined;
let generation = 0;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
	listeners.add(listener);
	return () => { listeners.delete(listener); };
};

export function refreshMistakes(fresh = false) {
	if (request && !fresh) return request;
	const version = ++generation;
	request = reader.read(fresh).then((data) => {
		if (!Array.isArray(data?.mistakes) || typeof data.counts?.open !== "number"
			|| typeof data.counts?.resolved !== "number" || !data.counts?.openBySubject) throw new Error("Invalid mistake snapshot");
		if (version !== generation || (state.data === data && !state.failed)) return;
		state = { data, failed: false };
		for (const listener of listeners) listener();
	}).catch(() => {
		if (version !== generation || state.failed) return;
		state = { ...state, failed: true };
		for (const listener of listeners) listener();
	}).finally(() => {
		if (version === generation) request = undefined;
	});
	return request;
}

export function useMistakes() {
	useEffect(() => { void refreshMistakes(); }, []);
	useServerEvent("mistakes-changed", () => void refreshMistakes(true));
	useServerEvent("chats-changed", () => void refreshMistakes(true));
	useServerResync(() => void refreshMistakes(true));
	return useSyncExternalStore(subscribe, () => state, () => initial);
}

export async function changeMistake(id: string, patch?: MistakePatch) {
	const response = await fetch(`/api/mistakes/${encodeURIComponent(id)}`, patch
		? { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(patch) }
		: { method: "DELETE" });
	if (!response.ok) throw new Error(patch ? "Chưa cập nhật được trạng thái lỗi." : "Chưa xóa được lỗi.");
	await refreshMistakes(true);
}

let scanRequest: Promise<{ ok: boolean; created: number; code?: string }> | undefined;
export function scanOlderSessions() {
	return scanRequest ??= fetch("/api/mistakes/scan", { method: "POST" })
		.then(async (res) => {
			const { created, code } = await res.json() as { created?: number; code?: string };
			return { ok: res.ok, created: created ?? 0, code };
		})
		.finally(() => { scanRequest = undefined; void refreshMistakes(true); });
}
