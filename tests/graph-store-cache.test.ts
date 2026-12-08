import assert from "node:assert/strict";
import { mkdtempDisposableSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

const profile = mkdtempDisposableSync(join(tmpdir(), "lh-graph-store-cache-"));
process.env.LH_DATA_DIR = profile.path;
const { LEDGER_FILES } = await import("../config.ts");
const { graphStore } = await import("../src/store/graph.ts");
after(() => profile.remove());

test("graph reads reuse parsed rows for the same mtime and size and isolate returned records", (t) => {
	const file = LEDGER_FILES.nodes;
	const node = { id: "n_cache", name: "First", statement: "A claim", aliases: ["Original"], createdAt: "2026-01-01", provenance: [] };
	const stamp = new Date("2026-01-01T00:00:00Z");
	const newer = new Date("2026-01-02T00:00:00Z");
	graphStore.rewriteLedgers({ nodes: [node] });
	utimesSync(file, stamp, stamp);
	const parse = JSON.parse;
	const spy = t.mock.method(JSON, "parse", (text: string) => parse(text));
	const parses = () => spy.mock.calls.filter(({ arguments: [text] }) => text.includes('"id":"n_cache"')).length;

	const first = graphStore.readNodes();
	assert.equal(parses(), 1);
	first[0]!.aliases.push("Caller edit");
	assert.deepEqual(graphStore.readNodes(), [node]);
	assert.equal(parses(), 1);

	writeFileSync(file, JSON.stringify({ ...node, name: "Other" }) + "\n");
	utimesSync(file, newer, newer);
	assert.equal(graphStore.readNodes()[0]!.name, "Other");
	assert.equal(parses(), 2, "a same-size change with a different mtime is reparsed");

	writeFileSync(file, JSON.stringify({ ...node, name: "Longer name" }) + "\n");
	utimesSync(file, newer, newer);
	assert.equal(graphStore.readNodes()[0]!.name, "Longer name");
	assert.equal(parses(), 3, "a size change with the same mtime is reparsed");
});

test("append and atomic rewrite invalidate graph reads even if timestamps match", () => {
	const row = { chatId: "chat_cache", fp: "old", tokens: 5, foldedAt: "2026-01-01" };
	const file = LEDGER_FILES.coverage;
	const stamp = new Date("2026-01-01T00:00:00Z");
	graphStore.appendCoverage(row);
	utimesSync(file, stamp, stamp);
	assert.deepEqual(graphStore.readCoverage(), [row]);
	const before = statSync(file);

	const next = { ...row, fp: "new" };
	graphStore.rewriteLedgers({ coverage: [next] });
	utimesSync(file, stamp, stamp);
	const after = statSync(file);
	assert.equal(after.size, before.size);
	assert.equal(after.mtimeMs, before.mtimeMs);
	assert.deepEqual(graphStore.readCoverage(), [next]);

	graphStore.appendCoverage(row);
	utimesSync(file, stamp, stamp);
	assert.deepEqual(graphStore.readCoverage(), [next, row]);
});
