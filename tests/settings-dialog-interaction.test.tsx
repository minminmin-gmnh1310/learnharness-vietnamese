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
import { AGENT_ROUTING_ROLES, type AgentRoutingSettings } from "../src/core/settings.ts";
import { AGENT_ROLE_LABELS } from "../src/core/agent-routing.ts";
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
	const claude = { provider: "claude-code", id: "sonnet", input: ["text", "image"], reasoning: true, supportedLevels: ["low", "medium", "high"] };
	globalThis.fetch = async (input, init) => {
		if (String(input) === "/api/settings") {
			settingsReads++;
			return Response.json({ settings: { version: 1, ...(offlineCli ? { claudeCode: { enabled: true } } : {}) } });
		}
		if (String(input) === "/api/keys") return Response.json({ keys: [], providers: [] });
		if (String(input) === "/api/settings/prompts") return Response.json({ prober: [], teacher: [], practice: [] });
		if (String(input) === "/api/models") return Response.json({
			// Unverified and paid entries may remain in the raw picker catalog.
			models: routing ? [
				{ provider: "openrouter", id: "vendor/paid", input: ["text", "image"] },
				{ provider: "openrouter", id: "meta/muse-ember-1.1:free", input: ["text"] },
				...(offlineCli ? [] : [claude]),
			] : [],
			routingModels: offlineCli ? [claude] : [],
			slots: {}, providers: routing ? [
				{ id: "claude-code", keyPresent: !offlineCli }, { id: "custom", keyPresent: true }, { id: "anthropic", keyPresent: true },
			] : [],
		});
		if (String(input).startsWith("/api/openrouter/free-models")) return Response.json({ fetchedAt: Date.now(), coolingDown: [], models: routing ? [
			{ id: "meta/muse-ember-1.1:free", name: "Muse", created: 1, contextLength: 160_000, supportsTools: true, supportsReasoning: true, supportsVision: false },
			{ id: "fixture/flash:free", name: "Flash", created: 1, contextLength: 40_000, supportsTools: true, supportsReasoning: false, supportsVision: true },
		] : [] });
		if (String(input) === "/api/settings/agentRouting" && init?.method === "PUT") {
			const agentRouting = JSON.parse(String(init.body));
			routingWrites.push(agentRouting);
			return Response.json({ settings: { version: 1, agentRouting, ...(offlineCli ? { claudeCode: { enabled: true } } : {}) } });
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

it("Agent Routing settings displays five roles and saves the exact free ID and Auto preference", async () => {
	const f = fixture({ routing: true });
	await f.mount(); await f.open("agentRouting");
	const panel = byTest("section-agentRouting");
	assert.equal(panel.querySelectorAll('select[aria-label^="Mức suy luận"]').length, 5);
	const provider = panel.querySelector<HTMLSelectElement>('select[aria-label="Nhà cung cấp · Trợ giảng chính"]')!;
	const model = panel.querySelector<HTMLSelectElement>('select[aria-label="Mô hình · Trợ giảng chính"]')!;
	const effort = panel.querySelector<HTMLSelectElement>('select[aria-label="Mức suy luận · Trợ giảng chính"]')!;
	const change = async (control: HTMLSelectElement, value: string) => {
		Object.defineProperty(control, "value", { configurable: true, value });
		await act(async () => { control.dispatchEvent(new window.Event("change", { bubbles: true })); });
	};
	await change(provider, "openrouter");
	assert.deepEqual(f.routingWrites, []);
	assert.ok(model.querySelector('option[value="meta/muse-ember-1.1:free"]'));
	await change(model, "meta/muse-ember-1.1:free");
	assert.equal(effort.disabled, false);
	for (const level of ["low", "medium", "high", "auto", "off"]) assert.ok(effort.querySelector(`option[value="${level}"]`));
	assert.match(effort.querySelector('option[value="auto"]')?.textContent ?? "", /Nhanh: Low · Cân bằng: Medium · Sâu: High/);
	await change(effort, "auto");
	assert.deepEqual(f.routingWrites, [
		{ teacher: { model: { provider: "openrouter", id: "meta/muse-ember-1.1:free" } } },
		{ teacher: { model: { provider: "openrouter", id: "meta/muse-ember-1.1:free" }, reasoningEffort: "auto" } },
	]);
	const select = (label: string) => panel.querySelector<HTMLSelectElement>(`select[aria-label="${label}"]`)!;
	const lastRouting = () => (f.routingWrites as AgentRoutingSettings[]).at(-1);
	await change(select("Nhà cung cấp · Baseline"), "claude-code");
	await change(select("Mô hình · Baseline"), "sonnet");
	await change(select("Chiến lược gợi ý"), "hybrid_baseline");
	const recommend = [...panel.querySelectorAll("button")].find((button) => button.textContent === "Tự gợi ý theo vai trò")!;
	await act(async () => { recommend.click(); });
	const recommended = lastRouting();
	assert.ok(recommended);
	assert.deepEqual(recommended.baseline, { provider: "claude-code", id: "sonnet" });
	assert.deepEqual(recommended.verifier?.model, recommended.baseline);
	assert.equal(recommended.verifier?.reasoningEffort, "high");
	assert.deepEqual(recommended.teacher?.fallbacks, [{ provider: "openrouter", id: "fixture/flash:free" }]);
	assert.match(panel.textContent ?? "", /Tools/);
	const toggle = [...panel.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')]
		.find((input) => input.closest("label")?.textContent?.includes("Cho phép dự phòng"))!;
	Object.defineProperty(toggle, "checked", { configurable: true, value: true });
	await act(async () => { toggle.dispatchEvent(new window.Event("click", { bubbles: true })); });
	assert.equal(lastRouting()?.allowPaidBaselineFallback, true);
});

it("routing uses the same verified filter for primary, Baseline and backup selectors", async () => {
	const f = fixture({ routing: true });
	await f.mount(); await f.open("agentRouting");
	const panel = byTest("section-agentRouting");
	const toggle = [...panel.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')]
		.find((input) => input.closest("label")?.textContent?.includes("Chỉ hiện model miễn phí"))!;
	assert.equal(toggle.checked, true);
	const modelLists: HTMLSelectElement[] = [];
	for (const label of ["Baseline", "Trợ giảng chính", "Dự phòng · Trợ giảng chính", "Đọc ảnh & Biểu đồ"]) {
		const provider = panel.querySelector<HTMLSelectElement>(`select[aria-label="Nhà cung cấp · ${label}"]`)!;
		Object.defineProperty(provider, "value", { configurable: true, value: "openrouter" });
		await act(async () => { provider.dispatchEvent(new window.Event("change", { bubbles: true })); });
		const model = panel.querySelector<HTMLSelectElement>(`select[aria-label="Mô hình · ${label}"]`)!;
		assert.equal(model.querySelector('option[value="vendor/paid"]'), null);
		assert.match(model.textContent ?? "", /Tools/);
		modelLists.push(model);
	}
	Object.defineProperty(toggle, "checked", { configurable: true, value: false });
	await act(async () => { toggle.dispatchEvent(new window.Event("click", { bubbles: true })); });
	assert.deepEqual(f.routingWrites.at(-1), { openrouterFreeOnly: false });
	assert.ok(modelLists.every((model) => model.querySelector('option[value="vendor/paid"]')));
});

it("every primary role and the Baseline list configured providers and save manual IDs with their selected provider", async () => {
	const f = fixture({ routing: true, offlineCli: true });
	await f.mount(); await f.open("agentRouting");
	const panel = byTest("section-agentRouting");
	const pick = async (label: string, providerId: string, id: string) => {
		const provider = panel.querySelector<HTMLSelectElement>(`select[aria-label="Nhà cung cấp · ${label}"]`)!;
		for (const id of ["claude-code", "custom", "anthropic"]) assert.ok(provider.querySelector(`option[value="${id}"]`));
		Object.defineProperty(provider, "value", { configurable: true, value: providerId });
		await act(async () => { provider.dispatchEvent(new window.Event("change", { bubbles: true })); });
		if (providerId === "claude-code") assert.ok(panel.querySelector(`select[aria-label="Mô hình · ${label}"] option[value="sonnet"]`));
		await act(async () => { panel.querySelector<HTMLButtonElement>(`button[aria-label="Nhập ID khác · ${label}"]`)!.click(); });
		const input = panel.querySelector<HTMLInputElement>(`input[aria-label="ID mô hình tùy chỉnh · ${label}"]`)!;
		input.value = id;
		await act(async () => { input.dispatchEvent(new window.Event("input", { bubbles: true })); });
		const save = input.parentElement!.querySelector<HTMLButtonElement>("button")!;
		assert.equal(save.disabled, false);
		await act(async () => { save.click(); });
	};
	const id = "proxy/deepseek-r1:exact";
	await pick("Baseline", "claude-code", id);
	for (const role of AGENT_ROUTING_ROLES) {
		const label = AGENT_ROLE_LABELS[role];
		const card = byTest(`agent-role-${role}`);
		assert.deepEqual([...card.querySelectorAll("select")].slice(0, 3).map((node) => node.getAttribute("aria-label")),
			[`Nhà cung cấp · ${label}`, `Mô hình · ${label}`, `Mức suy luận · ${label}`]);
		await pick(label, "custom", id);
	}
	const saved = (f.routingWrites as AgentRoutingSettings[]).at(-1);
	assert.deepEqual(saved?.baseline, { provider: "claude-code", id });
	for (const role of AGENT_ROUTING_ROLES) assert.deepEqual(saved?.[role]?.model, { provider: "custom", id });
});

it("the route badge renders the provider, exact free ID, and actual reasoning effort", () => {
	const model = { provider: "openrouter", id: "meta/muse-ember-1.1:free" };
	const html = renderToStaticMarkup(<AgentRouteBadge route={{ role: "teacher", model, reasoningEffort: "medium" }} />);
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
