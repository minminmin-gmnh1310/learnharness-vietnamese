import React, { act, useState } from "react";
import assert from "node:assert/strict";
import { afterEach, it } from "node:test";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import { HostDialog } from "../components/host-dialog.tsx";
import { AgentRouteBadge } from "../components/agent-route-badge.tsx";
import { InteractionLayersProvider, useInteractionLayers, type CloseOutcome, type InteractionLayersController } from "../components/interaction-layers.tsx";
import { SettingsDialogProvider, useSettingsDialog } from "../components/settings/settings-dialog.tsx";
import { BACKUP_DEFAULTS } from "../src/core/backup-settings.ts";
import { applyStudyModel, CURRENT_SETTINGS_VERSION, STUDY_AGENT_ROLES, type UserSettings } from "../src/core/settings.ts";
import { installModalDom } from "./modal-dom.ts";

let root: Root | undefined;
let restore: (() => void) | undefined;
const originalFetch = globalThis.fetch;
const byTest = (id: string) => {
	const element = document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
	assert(element, `missing ${id}`);
	return element;
};

function fixture({ routing = false, offlineCli = false } = {}) {
	const dom = parseHTML("<html><head></head><body><div id='root'></div></body></html>");
	const globals = { React, window: dom.window, document: dom.document, Element: dom.window.Element, HTMLElement: dom.window.HTMLElement, IS_REACT_ACT_ENVIRONMENT: true };
	const saved = new Map(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
	Object.assign(globalThis, globals);
	const restoreModal = installModalDom(dom);
	restore = () => {
		restoreModal();
		for (const [key, descriptor] of saved) {
			if (descriptor) Object.defineProperty(globalThis, key, descriptor);
			else Reflect.deleteProperty(globalThis, key);
		}
	};
	let settingsReads = 0;
	const routingWrites: unknown[] = [];
	let routingRecord: UserSettings = { version: CURRENT_SETTINGS_VERSION, ...(offlineCli ? { claudeCode: { enabled: true } } : {}),
		...(routing ? { studyModels: applyStudyModel({ provider: "chatgpt", id: "gpt-fixture" }) } : {}) };
	let failRoutingWrite = false;
	const claude = { provider: "claude-code", id: "sonnet", input: ["text", "image"], reasoning: true, supportedLevels: ["low", "medium", "high"] };
	globalThis.fetch = async (input, init) => {
		if (String(input) === "/api/settings") {
			settingsReads++;
			return Response.json({ settings: routing ? routingRecord : { version: 1 } });
		}
		if (String(input) === "/api/keys") return Response.json({ keys: [], providers: [] });
		if (String(input) === "/api/settings/prompts") return Response.json({ prober: [], teacher: [], practice: [] });
		if (String(input) === "/api/models") return Response.json({
			// Unverified and paid entries may remain in the raw picker catalog.
			models: routing ? [
				{ provider: "genzshop", id: "deepseek-v4.1-flash-1017", reasoning: true, supportedLevels: ["low", "medium", "high"] },
				{ provider: "genzshop", id: "genz-alternate", reasoning: true, supportedLevels: ["low", "medium", "high"] },
				{ provider: "chatgpt", id: "gpt-fixture", reasoning: true, supportedLevels: ["minimal", "low", "medium", "high", "xhigh"] },
				{ provider: "openrouter", id: "vendor/paid", input: ["text", "image"] },
				{ provider: "openrouter", id: "meta/muse-ember-1.1:free", input: ["text"] },
				...(offlineCli ? [] : [claude]),
			] : [],
			routingModels: offlineCli ? [claude] : [],
			slots: {}, providers: routing ? [
				{ id: "genzshop", keyPresent: true }, { id: "openrouter", keyPresent: true },
				{ id: "claude-code", keyPresent: !offlineCli }, { id: "custom", keyPresent: true }, { id: "anthropic", keyPresent: true }, { id: "chatgpt", keyPresent: true },
			] : [],
		});
		if (String(input) === "/api/settings/studyModels" && init?.method === "PUT") {
			const studyModels = JSON.parse(String(init.body));
			routingWrites.push(studyModels);
			if (failRoutingWrite) { failRoutingWrite = false; return new Response("<html>Bad gateway</html>", { status: 502 }); }
			routingRecord = { ...routingRecord, studyModels };
			return Response.json({ settings: routingRecord });
		}
		if (String(input) === "/api/search") return Response.json({ available: false });
		if (String(input) === "/api/backup/status") return Response.json({ settings: BACKUP_DEFAULTS, snapshots: [], directoryAvailable: false, running: false });
		return Response.json({});
	};
	let controller!: InteractionLayersController;
	let settings!: ReturnType<typeof useSettingsDialog>;
	let setChildren!: React.Dispatch<React.SetStateAction<string[]>>;
	let outcome: CloseOutcome = "closed";
	const closeCalls: string[] = [];
	function Harness() {
		controller = useInteractionLayers();
		settings = useSettingsDialog();
		const [children, changeChildren] = useState<string[]>([]);
		setChildren = changeChildren;
		return <>{children.map(id => <HostDialog key={id} open layerId={id} aria-label={id}
			onClose={() => {
				closeCalls.push(id);
				if (outcome === "closed") changeChildren(previous => previous.filter(child => child !== id));
				return outcome;
			}}><h2>{id}</h2><input data-testid={`${id}-draft`} defaultValue="child draft" /></HostDialog>)}</>;
	}
	root = createRoot(document.querySelector("#root")!);
	return {
		controller: () => controller,
		closeCalls,
		settingsReads: () => settingsReads,
		routingWrites,
		failNextRoutingWrite() { failRoutingWrite = true; },
		outcome(next: CloseOutcome) { outcome = next; },
		async mount() {
			await act(async () => root!.render(<InteractionLayersProvider><SettingsDialogProvider><Harness /></SettingsDialogProvider></InteractionLayersProvider>));
		},
		async open(section = "appearance", row?: string) { await act(async () => settings.open(section, row)); },
		async child(id: string) { await act(async () => setChildren(previous => [...previous, id])); },
		async disposeChildren() { await act(async () => setChildren([])); },
		async escape() {
			const event = new dom.window.Event("keydown", { bubbles: true, cancelable: true });
			Object.assign(event, { key: "Escape" });
			await act(async () => { controller.captureKeyDown(event as unknown as KeyboardEvent); document.dispatchEvent(event); });
			return event;
		},
	};
}

afterEach(async () => {
	await act(async () => root?.unmount()); root = undefined;
	await new Promise(resolve => setTimeout(resolve, 5));
	restore?.(); restore = undefined; globalThis.fetch = originalFetch;
});

it("General Settings describes the blank OpenRouter output budget and its bounds", async () => {
	const f = fixture(); await f.mount(); await f.open("general");
	const field = byTest("section-general").querySelector<HTMLInputElement>('input[aria-label="Số token đầu ra tối đa (OpenRouter)"]');
	assert.ok(field);
	assert.equal(field.value, "");
	assert.equal(field.placeholder, "Tự động");
	assert.equal(field.getAttribute("max"), "16384");
	const help = document.getElementById(field.getAttribute("aria-describedby")!);
	assert.match(help?.textContent ?? "", /Học nhanh 4\.096, Học cân bằng 8\.192, Học sâu 16\.384/);
});

it("one Agent tab applies a GenZ Shop model to all 12 slots and preserves a manual provider's exact ID", async () => {
	const f = fixture({ routing: true, offlineCli: true });
	await f.mount(); await f.open("agent");
	const panel = byTest("section-agent");
	assert.equal(document.querySelectorAll('[data-testid="settings-nav-agent"]').length, 1);
	assert.equal(document.querySelector('[data-testid="settings-nav-agentRouting"]'), null);
	assert.equal(panel.querySelector('[data-testid^="slot-row"]'), null);
	for (const role of STUDY_AGENT_ROLES) assert.ok(byTest(`study-role-${role}`));
	const change = async (label: string, value: string, tag = "select") => {
		const control = panel.querySelector<HTMLSelectElement | HTMLInputElement>(`${tag}[aria-label="${label}"]`)!;
		assert.ok(control, label);
		if (tag === "input") control.value = value;
		else Object.defineProperty(control, "value", { configurable: true, value });
		await act(async () => { control.dispatchEvent(new window.Event(tag === "input" ? "input" : "change", { bubbles: true })); });
	};
	await change("Áp dụng nhanh · Nhà cung cấp", "genzshop");
	const apply = [...panel.querySelectorAll("button")].find((button) => button.textContent === "Áp dụng cho mọi vai trò")!;
	assert.equal(apply.disabled, false);
	await act(async () => { apply.click(); });
	const defaults = applyStudyModel({ provider: "genzshop", id: "deepseek-v4.1-flash-1017" });
	assert.deepEqual(f.routingWrites.at(-1), defaults);
	await act(async () => { [...panel.querySelectorAll("button")].find((button) => button.textContent === "Học sâu")!.click(); });
	await change("Luyện tập · Nhà cung cấp", "claude-code");
	await change("Luyện tập · Mô hình", "proxy/deepseek-r1:exact", "input");
	const save = panel.querySelector<HTMLButtonElement>('button[aria-label="Lưu Luyện tập"]')!;
	assert.equal(save.disabled, false);
	await act(async () => { save.closest("form")!.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true })); });
	assert.deepEqual(f.routingWrites.at(-1), {
		...defaults,
		deep: { ...defaults.deep, practice: { provider: "claude-code", model: "proxy/deepseek-r1:exact", reasoningEffort: "high" } },
	});
});

it("auto-saves provider, catalog model and effort, retains a failed edit and reloads the acknowledged version 2 matrix", async () => {
	const f = fixture({ routing: true });
	await f.mount(); await f.open("agent");
	const control = (label: string) => byTest("section-agent").querySelector<HTMLSelectElement>(`select[aria-label="Kiểm tra · ${label}"]`)!;
	const select = async (label: string, value: string) => {
		const element = control(label);
		Object.defineProperty(element, "value", { configurable: true, value });
		await act(async () => element.dispatchEvent(new window.Event("change", { bubbles: true })));
		Reflect.deleteProperty(element, "value");
	};
	const tab = async (name: string) => {
		const button = [...byTest("section-agent").querySelectorAll("button")].find(el => el.textContent === name)!;
		await act(async () => button.click());
	};
	const last = () => f.routingWrites.at(-1) as NonNullable<UserSettings["studyModels"]>;
	await tab("Học nhanh");
	await select("Nhà cung cấp", "genzshop");
	assert.deepEqual(last().fast?.probing, { provider: "genzshop", model: "deepseek-v4.1-flash-1017", reasoningEffort: "low" });
	assert.match(byTest("section-agent").textContent ?? "", /Đã lưu cấu hình mô hình/);
	await select("Mô hình trong danh mục", "genz-alternate");
	assert.equal(last().fast?.probing?.model, "genz-alternate");
	f.failNextRoutingWrite();
	await select("Suy luận", "high");
	assert.match(byTest("settings-error").textContent ?? "", /Không lưu được cấu hình mô hình \(HTTP 502\)/);
	assert.notEqual(byTest("section-agent").querySelector<HTMLButtonElement>('button[aria-label="Lưu Kiểm tra"]')?.disabled, true);
	await select("Suy luận", "medium");
	assert.equal(last().fast?.probing?.reasoningEffort, "medium");
	assert.equal(last().deep?.probing?.provider, "chatgpt");
	await tab("Học sâu"); await tab("Học nhanh");
	assert.equal(byTest("study-role-probing").querySelector<HTMLInputElement>('input[aria-label="Kiểm tra · Mô hình"]')?.value, "genz-alternate");
	await f.escape(); await f.open("agent"); await tab("Học nhanh");
	assert.equal(f.settingsReads(), 2);
	assert.equal(byTest("study-role-probing").querySelector<HTMLInputElement>('input[aria-label="Kiểm tra · Mô hình"]')?.value, "genz-alternate");
});

it("the route badge renders the provider, exact free ID, and actual reasoning effort", () => {
	const model = { provider: "openrouter", id: "meta/muse-ember-1.1:free" };
	const html = renderToStaticMarkup(<AgentRouteBadge route={{ role: "teaching", model, reasoningEffort: "medium" }} />);
	assert.match(html, /title="openrouter:meta\/muse-ember-1\.1:free"/);
	assert.match(html, /Suy luận Trung bình \(Medium\)/);
});

it("Settings remains painted, mounted and stateful beneath a child; one Escape restores only Settings", async () => {
	const f = fixture(); await f.mount(); await f.open();
	const frame = byTest("settings-dialog"), content = byTest("settings-content");
	const modal = frame.closest<HTMLElement>("[data-interaction-layer]")!;
	const invoker = byTest("settings-nav-appearance");
	await act(async () => invoker.focus()); content.scrollTop = 47;
	await f.child("child");
	assert.equal(frame.isConnected, true); assert.equal(frame.hidden, false);
	assert.notEqual(frame.style.display, "none"); assert.equal(modal.hasAttribute("inert"), true);
	assert.equal(content.scrollTop, 47); assert.equal(f.settingsReads(), 1);
	assert.equal(document.activeElement?.getAttribute("data-testid"), "child-draft");
	const event = await f.escape();
	assert.equal(event.defaultPrevented, true); assert.deepEqual(f.closeCalls, ["child"]);
	assert.ok(byTest("settings-dialog") === frame); assert.equal(modal.hasAttribute("inert"), false);
	assert.equal(content.scrollTop, 47); assert.equal(f.settingsReads(), 1);
	await new Promise(resolve => setTimeout(resolve, 5));
	assert.ok(document.activeElement === invoker, `focus returned to ${document.activeElement?.getAttribute("data-testid") ?? document.activeElement?.tagName}`);
	await f.escape(); assert.equal(document.querySelector('[data-testid="settings-dialog"]'), null);
});

for (const outcome of ["blocked", "handled-without-close", "pending"] as const) {
	it(`return-to Settings stops at ${outcome} without retargeting or queued navigation`, async () => {
		const f = fixture(); await f.mount(); await f.open(); await f.child("guarded"); f.outcome(outcome);
		const frame = byTest("settings-dialog");
		await f.open("agent");
		assert.deepEqual(f.closeCalls, ["guarded"]);
		assert.equal(byTest("settings-nav-appearance").getAttribute("aria-current"), "true");
		assert.equal(byTest("settings-nav-agent").getAttribute("aria-current"), "false");
		assert.ok(byTest("settings-dialog") === frame);
		await f.disposeChildren();
		assert.equal(byTest("settings-nav-appearance").getAttribute("aria-current"), "true", "later cancellation completion must not trigger queued navigation");
		await f.open("agent");
		assert.equal(byTest("settings-nav-agent").getAttribute("aria-current"), "true");
		assert.equal(f.settingsReads(), 1);
	});
}

it("return-to closes each intervening layer once, top down, then retargets the same Settings instance", async () => {
	const f = fixture(); await f.mount(); await f.open();
	const frame = byTest("settings-dialog");
	await f.child("lower"); await f.child("upper"); await f.open("graph");
	assert.deepEqual(f.closeCalls, ["upper", "lower"]);
	assert.equal(document.querySelectorAll('[data-testid="settings-dialog"]').length, 1);
	assert.ok(byTest("settings-dialog") === frame);
	assert.equal(byTest("settings-nav-graph").getAttribute("aria-current"), "true");
	assert.equal(f.settingsReads(), 1);
	assert.equal(f.controller().getSnapshot().length, 1);
});

it("fresh Settings opens above an existing dialog and is not destroyed by unloading that dialog", async () => {
	const f = fixture(); await f.mount(); await f.child("plugin-origin");
	const origin = byTest("plugin-origin-draft");
	await f.open();
	const frame = byTest("settings-dialog");
	assert.equal(origin.isConnected, true);
	assert.equal(origin.closest("[data-interaction-layer]")?.hasAttribute("inert"), true);
	assert.ok(f.controller().getActiveModal()?.rootRef.current === frame.closest("[data-interaction-layer]"));
	await f.disposeChildren();
	assert.ok(byTest("settings-dialog") === frame); assert.equal(f.controller().getSnapshot().length, 1);
	assert.deepEqual(f.closeCalls, [], "external unload is not a domain close request");
});

it("same-instance Settings retarget synchronously invalidates an older pending opening intent", async () => {
	const f = fixture(); await f.mount(); await f.open();
	const intent = f.controller().beginOpening(byTest("settings-nav-appearance"));
	assert.equal(f.controller().isOpeningCurrent(intent), true);
	await f.open();
	assert.equal(f.controller().isOpeningCurrent(intent), false);
	assert.equal(f.settingsReads(), 1);
});
