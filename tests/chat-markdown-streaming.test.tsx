import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { test } from "node:test";
import type { parseHTML } from "linkedom";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { Chat } from "../components/chat.tsx";
import { KeyboardShortcuts } from "../components/keyboard-shortcuts.tsx";
import { readSourceText, sourceElements } from "../components/selection-text.ts";
import type { LhMessage } from "../src/core/index.ts";
import { messageAnchorId, newUserMessage } from "../src/core/index.ts";
import { mountPluginChrome } from "./helpers/plugin-chrome.tsx";

const pathname = "/chat/one";

function prepareTranscriptDom(dom: ReturnType<typeof parseHTML>) {
	const prototype = dom.window.HTMLElement.prototype;
	const saved = [[dom.window, "location"], [dom.window, "localStorage"], [prototype, "getAnimations"], [prototype, "offsetWidth"]]
		.map(([object, key]) => ({ object: object as object, key: key as string, descriptor: Object.getOwnPropertyDescriptor(object, key as string) }));
	const values = new Map<string, string>();
	Object.defineProperty(dom.window, "location", { configurable: true, value: new URL(`http://fixture${pathname}`) });
	Object.defineProperty(dom.window, "localStorage", { configurable: true, value: { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => values.set(key, value), removeItem: (key: string) => values.delete(key) } });
	Object.defineProperty(prototype, "getAnimations", { configurable: true, value: () => [] });
	Object.defineProperty(prototype, "offsetWidth", { configurable: true, get() { return this.clientWidth; } });
	return () => { for (const { object, key, descriptor } of saved) { if (descriptor) Object.defineProperty(object, key, descriptor); else Reflect.deleteProperty(object, key); } };
}

test("an SSE reconnect refreshes the chat header title without replacing the transcript", async (t) => {
	let openEvents!: () => void;
	let savedTitle = "Tiêu đề ban đầu";
	const messages = [newUserMessage("Nội dung đang hiển thị")];
	const fixture = await mountPluginChrome({ activate() {} },
		<Chat chatId="one" title={savedTitle} initialMessages={messages} />, {
			pathname,
			prepareDom(dom) {
				const restore = prepareTranscriptDom(dom);
				const observer = Object.getOwnPropertyDescriptor(globalThis, "ResizeObserver");
				Object.assign(globalThis, { ResizeObserver: class { observe() {} unobserve() {} disconnect() {} } });
				return () => {
					restore();
					if (observer) Object.defineProperty(globalThis, "ResizeObserver", observer);
					else Reflect.deleteProperty(globalThis, "ResizeObserver");
				};
			},
			connect: () => ({ close() {}, onEvent() {}, onOpen(callback) { openEvents = callback; } }),
			fetch: async input => {
				const url = String(input);
				if (url === "/api/chats/one") return Response.json({ id: "one", title: savedTitle,
					messages: [newUserMessage("Nội dung khác trên máy chủ")] });
				if (url === "/api/models") return Response.json({ providers: [], models: [], slots: {} });
				if (url === "/api/settings") return Response.json({});
				if (url === "/api/jobs?chatId=one") return Response.json({ jobs: [], turnInFlight: false });
				if (url === "/api/chats/one/side-chats") return Response.json({ threads: [] });
				return new Response(null, { status: 404 });
			},
		});
	t.after(() => fixture.close());
	await act(async () => openEvents());
	assert.match(fixture.document.body.textContent!, /Tiêu đề ban đầu/);
	savedTitle = "Tiêu đề tự động mới";
	await act(async () => openEvents());
	assert.match(fixture.document.body.textContent!, /Tiêu đề tự động mới/);
	assert.match(fixture.document.body.textContent!, /Nội dung đang hiển thị/);
	assert.doesNotMatch(fixture.document.body.textContent!, /Nội dung khác trên máy chủ/);
});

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
			pathname,
			prepareDom: prepareTranscriptDom,
			fetch: async input => {
				const url = String(input);
				if (url === "/api/models") return Response.json({ providers: [], models: [], slots: {} });
				if (url === "/api/settings") return Response.json({});
				if (url === "/api/chats/one") return Response.json({ id: "one", messages });
				if (url === "/api/chats/one/side-chats") return Response.json({ threads: [] });
				if (url === "/api/jobs?chatId=one") return Response.json({ jobs: [], turnInFlight: true });
				if (url === "/api/subjects") return Response.json({}, { status: 503 });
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

test("notebook cards stay collapsed and the session viewer copies and exports notes outside the transcript window", async (t) => {
	const oldest: LhMessage = { ...fauxAssistantMessage(":::notebook Kỳ vọng\n- Ghi chú đầu phiên.\n:::"), id: "oldest" };
	const recent: LhMessage = { ...fauxAssistantMessage("Đúng rồi!\n\n:::notebook Phương sai\n- Độ phân tán $x^2$.\n:::"), id: "recent" };
	const messages = [oldest, ...Array.from({ length: 25 }, (_, index) => newUserMessage(`Earlier reply ${index}`)), recent];
	const clipboard: string[] = [];
	const downloads: string[] = [];
	const blobs: Blob[] = [];
	const subject = { id: "probability", name: "Xác suất", sources: [] };
	const saved = ["ResizeObserver", "navigator"].map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
	Object.defineProperty(globalThis, "ResizeObserver", { configurable: true, value: class { observe() {} unobserve() {} disconnect() {} } });
	Object.defineProperty(globalThis, "navigator", { configurable: true, value: { clipboard: { writeText: async (value: string) => { clipboard.push(value); } } } });
	t.mock.method(URL, "createObjectURL", (blob: Blob) => { blobs.push(blob); return "blob:fixture"; });
	t.mock.method(URL, "revokeObjectURL", () => {});
	let fixture: Awaited<ReturnType<typeof mountPluginChrome>> | undefined;
	try {
		fixture = await mountPluginChrome({ activate() {} }, <><KeyboardShortcuts /><Chat chatId="one" title="Đại lượng ngẫu nhiên" initialSubjectId={subject.id} initialMessages={messages} /></>, {
			pathname,
			prepareDom(dom) {
				const restore = prepareTranscriptDom(dom);
				const prototype = dom.window.HTMLElement.prototype;
				const height = Object.getOwnPropertyDescriptor(prototype, "scrollHeight");
				Object.defineProperty(prototype, "scrollHeight", { configurable: true, get() {
					return this.matches('[role="dialog"][aria-label="Vở ghi của phiên"] .overflow-auto') ? 900 : 0;
				} });
				const create = dom.document.createElement.bind(dom.document);
				const mock = t.mock.method(dom.document, "createElement", (name: string) => {
					const element = create(name);
					if (name === "a") {
						const anchor = element as HTMLAnchorElement;
						anchor.click = () => { downloads.push(anchor.download); };
					}
					return element;
				});
				return () => {
					mock.mock.restore();
					if (height) Object.defineProperty(prototype, "scrollHeight", height);
					else Reflect.deleteProperty(prototype, "scrollHeight");
					restore();
				};
			},
			fetch: async input => {
				const url = String(input);
				if (url === "/api/models") return Response.json({ providers: [], models: [], slots: {} });
				if (url === "/api/settings") return Response.json({});
				if (url === "/api/chats/one") return Response.json({ id: "one", messages });
				if (url === "/api/chats/one/side-chats") return Response.json({ threads: [] });
				if (url === "/api/jobs?chatId=one") return Response.json({ jobs: [] });
				if (url === "/api/subjects") return Response.json({ subjects: [subject] });
				assert.fail(`Unexpected fixture request: ${url}`);
			},
		});
		const { document, click } = fixture;
		const button = (label: string, scope: ParentNode = document) => {
			const found = Array.from(scope.querySelectorAll<HTMLButtonElement>("button")).find(element => element.textContent?.trim() === label);
			assert.ok(found, `Missing button: ${label}`);
			return found;
		};
		const card = button("Ghi vào vở: Phương sai");
		assert.equal(card.getAttribute("aria-expanded"), "false");
		assert.doesNotMatch(document.body.textContent ?? "", /Kỳ vọng|Độ phân tán|:::notebook/);
		assert.equal(readSourceText(sourceElements(document, "recent")).text, "Đúng rồi!");
		await click(document.querySelector<HTMLButtonElement>('[aria-label="Sao chép ghi chú"]')!);
		assert.equal(clipboard[0], "# Phương sai\n\n- Độ phân tán $x^2$.\n");
		assert.equal(card.getAttribute("aria-expanded"), "false");
		await click(card);
		assert.equal(card.getAttribute("aria-expanded"), "true");
		assert.match(document.body.textContent ?? "", /Độ phân tán/);
		assert.ok(document.querySelector(".katex"));
		await click(card);
		assert.equal(card.getAttribute("aria-expanded"), "false");

		const key = async (target: HTMLElement, key: string, altKey = false) => {
			const event = Object.assign(new window.Event("keydown", { bubbles: true, cancelable: true }), { key, altKey });
			await act(async () => { target.dispatchEvent(event); });
			return event.defaultPrevented;
		};
		const notebook = button("Vở ghi (2)");
		const composer = document.querySelector<HTMLElement>('textarea,[contenteditable="true"]');
		assert.ok(composer);
		composer.focus();
		assert.equal(await key(composer, "v"), false);
		assert.equal(await key(composer, "v", true), true);
		const dialog = document.querySelector<HTMLElement>('[role="dialog"][aria-label="Vở ghi của phiên"]');
		assert.ok(dialog);
		const scroller = dialog.querySelector<HTMLElement>(".overflow-auto")!;
		assert.equal(document.activeElement, scroller);
		assert.equal(scroller.scrollTop, 900);
		assert.ok(scroller.parentElement?.classList.contains("w-[min(92vw,69rem)]"));
		assert.match(dialog.textContent ?? "", /Môn học: Xác suất.*?1\. Kỳ vọng.*?Ghi chú đầu phiên\..*?2\. Phương sai/s);
		assert.ok(dialog.querySelector(".katex"));
		await click(button("Copy toàn bộ", dialog));
		assert.match(clipboard[1]!, /^# Vở ghi: Đại lượng ngẫu nhiên\n\n\*\*Môn học:\*\* Xác suất\n[\s\S]*\$x\^2\$/);
		assert.match(clipboard[1]!, /## 1\. Kỳ vọng[\s\S]*## 2\. Phương sai/);
		assert.ok(button("Đã sao chép", dialog));
		await click(button("Xuất .md", dialog));
		assert.deepEqual(downloads, ["dai-luong-ngau-nhien-vo-ghi.md"]);
		assert.equal(blobs[0]?.type, "text/markdown;charset=utf-8");
		assert.equal(await blobs[0]?.text(), clipboard[1]);
		scroller.scrollTop = 50;
		assert.equal(await key(scroller, "v", true), true);
		assert.equal(document.querySelector('[aria-label="Vở ghi của phiên"]'), null);
		await new Promise(resolve => setTimeout(resolve, 10));
		assert.equal(document.activeElement, composer);
		notebook.focus();
		await click(notebook);
		const reopened = document.querySelector<HTMLElement>('[aria-label="Vở ghi của phiên"] .overflow-auto')!;
		assert.equal(reopened.scrollTop, 900);
		assert.equal(await key(reopened, "Escape"), true);
		assert.equal(document.querySelector('[aria-label="Vở ghi của phiên"]'), null);
		await new Promise(resolve => setTimeout(resolve, 10));
		assert.equal(document.activeElement, notebook);

		await fixture.render(<><KeyboardShortcuts /><Chat key="empty" chatId="one" title="Phiên trống" initialMessages={[]} /></>);
		const empty = button("Vở ghi (0)");
		empty.focus();
		assert.equal(await key(empty, "v", true), true);
		const emptyDialog = document.querySelector<HTMLElement>('[aria-label="Vở ghi của phiên"]')!;
		assert.match(emptyDialog.textContent ?? "", /Phiên này chưa có ghi chú nào/);
		assert.equal(button("Xuất .md", emptyDialog).disabled, true);
		assert.equal(await key(button("Đóng", emptyDialog), "Escape"), true);
		assert.equal(document.querySelector('[aria-label="Vở ghi của phiên"]'), null);
	} finally {
		await fixture?.close();
		for (const [key, descriptor] of saved) {
			if (descriptor) Object.defineProperty(globalThis, key, descriptor);
			else Reflect.deleteProperty(globalThis, key);
		}
	}
});
