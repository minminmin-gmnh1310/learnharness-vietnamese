import assert from "node:assert/strict";
import { test } from "node:test";
import { createSnapshotReader, sourceSnapshots } from "../components/graph-snapshots.ts";

test("keeps a warm snapshot, shares reads, and revalidates after an in-flight response", async (t) => {
	const body = (label: string) => ({
		organization: { version: 1, folders: [], placements: {} },
		sources: [{ id: "a", kind: "notes", label }],
	});
	let respond!: (response: Response) => void;
	let index = 0;
	const fetch = t.mock.method(globalThis, "fetch", async () => {
		index++;
		if (index === 3) return new Promise<Response>((resolve) => { respond = resolve; });
		return Response.json(body(index < 3 ? "Original" : "Newest"));
	});

	const firstRead = sourceSnapshots.read();
	assert.equal(sourceSnapshots.read(), firstRead);
	const first = await firstRead;
	assert.equal(fetch.mock.callCount(), 1);
	assert.equal(sourceSnapshots.peek(), first);
	assert.equal(await sourceSnapshots.read(), first, "an unchanged response keeps the array references");

	const oldRead = sourceSnapshots.read();
	await Promise.resolve();
	const fresh = sourceSnapshots.read(true);
	assert.equal(sourceSnapshots.read(true), fresh, "one follow-up request serves overlapping invalidations");
	assert.equal(sourceSnapshots.peek(), first, "warm data remains available during refresh");
	assert.equal((await fresh).sources[0]?.label, "Newest");
	respond(Response.json(body("In flight")));
	assert.equal((await oldRead).sources[0]?.label, "Newest");
	assert.equal(sourceSnapshots.peek()?.sources[0]?.label, "Newest");
	assert.equal(fetch.mock.callCount(), 4);
});

test("closing one reader preserves shared work, closing the last discards its late response", async (t) => {
	const snapshots = createSnapshotReader<{ label: string }>("/api/snapshot");
	const first = new AbortController();
	const second = new AbortController();
	let respond: ((response: Response) => void) | undefined;
	let transportSignal!: AbortSignal;
	t.mock.method(globalThis, "fetch", async (_url: string, options: RequestInit) => {
		if (respond) return Response.json({ label: "Reopened" });
		transportSignal = options.signal!;
		return new Promise<Response>((resolve) => { respond = resolve; });
	});
	const oldRead = snapshots.read(false, first.signal);
	assert.equal(snapshots.read(false, second.signal), oldRead);
	await Promise.resolve();
	first.abort();
	assert.equal(transportSignal.aborted, false);
	second.abort();
	assert.equal(transportSignal.aborted, true);
	assert.deepEqual(await snapshots.read(), { label: "Reopened" });
	assert.ok(respond);
	respond(Response.json({ label: "Retired" }));
	await assert.rejects(oldRead, { name: "AbortError" });
	assert.deepEqual(snapshots.peek(), { label: "Reopened" });
});
