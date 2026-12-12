import assert from "node:assert/strict";
import { test } from "node:test";
import { POST } from "../app/api/graph/import/route.ts";

test("raw files cannot be imported directly into the study Graph", async () => {
	const reply = POST();
	assert.equal(reply.status, 410);
	assert.match((await reply.json()).error, /Graph chỉ ghi kiến thức đã học/);
});
