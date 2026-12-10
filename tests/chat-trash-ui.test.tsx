import React from "react";
import assert from "node:assert/strict";
import { test } from "node:test";
import { ChatTrash } from "../components/chat-trash.tsx";
import { mountPluginChrome } from "./helpers/plugin-chrome.tsx";

(globalThis as Record<string, unknown>).React = React;

test("shows trashed sessions and subject names, restores directly, and confirms permanent deletion", async () => {
	const deletedAt = "2026-01-01T08:00:00.000Z";
	let chats = [
		{ id: "recent", title: "Ví dụ Bayes", subjectId: "prob", subjectName: "Xác suất", deletedAt },
		{ id: "old", title: "Bài cũ", subjectId: null, deletedAt },
	];
	let restored = 0;
	const mutations: string[] = [];
	const fixture = await mountPluginChrome({ activate() {} }, <ChatTrash onRestore={() => { restored++; }} />, {
		fetch: async (input, init) => {
			const url = String(input);
			if (url === "/api/chats/trash" && !init?.method) return Response.json({ chats });
			if (url === "/api/chats/trash/recent/restore" && init?.method === "POST") {
				chats = chats.filter(({ id }) => id !== "recent");
				mutations.push("restore");
				return Response.json({ ok: true });
			}
			if (url === "/api/chats/trash" && init?.method === "DELETE") {
				chats = [];
				mutations.push("empty");
				return Response.json({ removed: 1 });
			}
			return new Response(null, { status: 404 });
		},
	});
	try {
		const button = (caption: RegExp) => {
			const match = Array.from(fixture.document.querySelectorAll<HTMLButtonElement>("button")).find(({ textContent }) => caption.test(textContent ?? ""));
			assert.ok(match, `Missing button ${caption}`);
			return match;
		};
		await fixture.click(button(/Thùng rác\(2\)/));
		const dialog = fixture.document.querySelector('[role="dialog"]');
		assert.match(dialog?.textContent ?? "", /Ví dụ BayesXác suất/);
		assert.equal(dialog?.querySelector("time")?.getAttribute("datetime"), deletedAt);
		await fixture.click(button(/^Khôi phục$/));
		assert.equal(restored, 1);
		assert.deepEqual(mutations, ["restore"]);
		await fixture.click(button(/^Dọn sạch thùng rác$/));
		assert.match(dialog?.textContent ?? "", /Xóa vĩnh viễn mọi phiên/);
		assert.deepEqual(mutations, ["restore"]);
		await fixture.click(button(/^Xóa vĩnh viễn$/));
		assert.deepEqual(mutations, ["restore", "empty"]);
		assert.match(dialog?.textContent ?? "", /Thùng rác trống/);
	} finally { await fixture.close(); }
});
