import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { test } from "node:test";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { Chat } from "../components/chat.tsx";
import { readSourceText, sourceElements } from "../components/selection-text.ts";
import type { LhMessage } from "../src/core/index.ts";
import { messageAnchorId, newUserMessage } from "../src/core/index.ts";
import { mountPluginChrome } from "./helpers/plugin-chrome.tsx";

test("the real transcript repairs only the arriving Markdown part, and finishes it before the turn settles", async () => {
	const oldest: LhMessage = { ...fauxAssistantMessage("Oldest transcript explanation"), id: "oldest" };
	const previous: LhMessage = { ...fauxAssistantMessage("before **literal"), id: "previous" };
	const earlier = Array.from({ length: 41 }, (_, index) => newUserMessage(`Earlier reply ${index}`));
	const messages = [oldest, ...earlier, previous];
	let writer!: ReadableStreamDefaultController<Uint8Array>;
	const stream = new ReadableStream<Uint8Array>({ start(controller) { writer = controller; } });
	const frame = (type: string, message: LhMessage) => act(async () => {
		writer.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ type, message })}\n\n`));
	});
	const savedObserver = Object.getOwnPropertyDescriptor(globalThis, "ResizeObserver");
	Object.assign(globalThis, { ResizeObserver: class { observe() {} unobserve() {} disconnect() {} } });
	let fixture: Awaited<ReturnType<typeof mountPluginChrome>> | undefined;
	try {
		fixture = await mountPluginChrome({ activate() {} }, <Chat chatId="one" title="Markdown fixture" initialMessages={messages} initiallyInFlight />, {
			pathname: "/chat/one",
			prepareDom(dom) {
				const prototype = dom.window.HTMLElement.prototype;
				const saved = [[dom.window, "location"], [dom.window, "localStorage"], [prototype, "getAnimations"], [prototype, "offsetWidth"]]
					.map(([object, key]) => ({ object: object as object, key: key as string, descriptor: Object.getOwnPropertyDescriptor(object, key as string) }));
				const values = new Map<string, string>();
				Object.defineProperty(dom.window, "location", { configurable: true, value: new URL("http://fixture/chat/one") });
				Object.defineProperty(dom.window, "localStorage", { configurable: true, value: { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => values.set(key, value), removeItem: (key: string) => values.delete(key) } });
				Object.defineProperty(prototype, "getAnimations", { configurable: true, value: () => [] });
				Object.defineProperty(prototype, "offsetWidth", { configurable: true, get() { return this.clientWidth; } });
				return () => { for (const { object, key, descriptor } of saved) { if (descriptor) Object.defineProperty(object, key, descriptor); else Reflect.deleteProperty(object, key); } };
			},
			fetch: async input => {
				const url = String(input);
				if (url === "/api/models") return Response.json({ providers: [], models: [], slots: {} });
				if (url === "/api/settings") return Response.json({});
				if (url === "/api/chats/one") return Response.json({ id: "one", messages });
				if (url === "/api/chats/one/side-chats") return Response.json({ threads: [] });
				if (url === "/api/jobs?chatId=one") return Response.json({ jobs: [], turnInFlight: true });
				if (url === "/api/chats/one/stream") return new Response(stream);
				assert.fail(`Unexpected fixture request: ${url}`);
			},
		});
		const { document } = fixture;
		const source = () => sourceElements(document, "active");
		const olderButton = () => document.querySelector<HTMLElement>('[data-testid="load-earlier-messages"]');
		const visibleUsers = () => document.querySelectorAll('[data-testid="user-message"]').length;
		const previousPassage = sourceElements(document, "previous")[0];
		assert.equal(visibleUsers(), 19, "the initial transcript shows only the most recent 20 rows");
		assert.equal(document.getElementById(messageAnchorId("oldest")), null);
		const transcript = document.querySelector("[data-session-find-root]")!;
		const viewport = transcript.parentElement!.parentElement!;
		Object.defineProperty(viewport, "scrollHeight", { get: () => visibleUsers() * 10, configurable: true });
		viewport.scrollTop = 37;
		await fixture.click(olderButton()!);
		assert.equal(visibleUsers(), 39);
		assert.equal(viewport.scrollTop, 237, "prepending retains the reader's position");
		assert.ok(sourceElements(document, "previous")[0] === previousPassage, "already-visible markup remains mounted");

		Object.defineProperty(viewport, "scrollTo", { value: () => {}, configurable: true });
		await act(async () => {
			window.location.hash = messageAnchorId("oldest");
			window.dispatchEvent(new window.Event("hashchange"));
		});
		await act(async () => { await new Promise(resolve => setTimeout(resolve, 90)); });
		assert.ok(document.getElementById(messageAnchorId("oldest"))?.classList.contains("lh-source-highlight"));
		assert.equal(olderButton(), null);
		const partial = { ...fauxAssistantMessage("a **bold"), id: "active" };
		assert.equal(readSourceText(sourceElements(document, "previous")).text, "before **literal");
		await frame("message_start", partial);
		assert.equal(source()[0]?.querySelector("strong")?.textContent, "bold");
		assert.equal(readSourceText(sourceElements(document, "previous")).text, "before **literal");

		// Provider-native reasoning may follow prose, but the transcript puts it above prose.
		const thinking = { ...partial, content: [...partial.content, { type: "thinking" as const, thinking: "One more thought" }] };
		await frame("message_update", thinking);
		assert.equal(readSourceText(source()).text, "a **bold", "the preceding prose is already complete");
		assert.match(document.body.textContent ?? "", /Thinking\.\.\./);

		const output = { ...thinking, stopReason: "toolUse" as const, content: [...thinking.content, fauxToolCall("send_to_user", { message: "next **emphasis" }, { id: "send" })] };
		await frame("message_update", output);
		assert.equal(source()[0]?.querySelector("strong"), null);
		assert.equal(source()[1]?.querySelector("strong")?.textContent, "emphasis");
		await frame("message_end", output);
		// No [DONE] or canonical GET yet: this is the same native-source wrapper.
		assert.equal(source()[1]?.querySelector("strong"), null);
		assert.equal(readSourceText(source()).text, "a **bold\nnext **emphasis");
	} finally {
		await fixture?.close();
		// The fixture unmount detaches the consume; unblock the synthetic reader.
		try { writer.close(); } catch { /* already cancelled by the reader */ }
		if (savedObserver) Object.defineProperty(globalThis, "ResizeObserver", savedObserver); else Reflect.deleteProperty(globalThis, "ResizeObserver");
	}
});
