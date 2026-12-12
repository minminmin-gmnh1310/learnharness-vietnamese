import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { renderToString } from "react-dom/server";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime.js";
import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime.js";
import { Chat } from "../components/chat.tsx";
import { ActivityProvider } from "../components/activity-dock.tsx";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";
import { PluginsProvider } from "../components/plugins.tsx";
import { ServerEventsProvider } from "../components/server-events.tsx";
import { AppearanceProvider } from "../components/settings/appearance.tsx";
import { SettingsDialogProvider } from "../components/settings/settings-dialog.tsx";
import { SidebarProvider } from "../components/sidebar.tsx";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { projectView } from "../src/core/view.ts";
import type { LhMessage } from "../src/core/native-messages.ts";
import { commentary, internalPlanning } from "./fixtures/genzshop-commentary.ts";
import { DEFAULT_THEME } from "../src/core/themes.ts";

// `next dev` server-renders every chat page with React's development build,
// which seals each useRef object (Object.seal). A property assigned to a ref
// afterwards throws "object is not extensible" and the page returns 500.
// Production builds skip the seal, so only dev broke. This renders the chat
// the same way, inside the providers app/layout.tsx and AppShell give it.
function renderChat(messages: LhMessage[], transcriptMaxWidth?: number) {
	const router = { bfcacheId: "fixture", back() {}, forward() {}, refresh() {}, hmrRefresh() {}, push() {}, replace() {}, async prefetch() {} };
	return renderToString(
		<AppRouterContext.Provider value={router}>
			<PathnameContext.Provider value="/chat/chat_dev_render">
				<ServerEventsProvider>
					<PluginsProvider>
						<AppearanceProvider initialAppearance={transcriptMaxWidth === undefined ? undefined : { transcriptMaxWidth }} initialTheme={DEFAULT_THEME}>
							<SidebarProvider>
								<ActivityProvider>
									<InteractionLayersProvider>
										<SettingsDialogProvider>
											<Chat chatId="chat_dev_render" title="Dev render" kind="teach" initialMessages={messages} initialConfigured={false} />
										</SettingsDialogProvider>
									</InteractionLayersProvider>
								</ActivityProvider>
							</SidebarProvider>
						</AppearanceProvider>
					</PluginsProvider>
				</ServerEventsProvider>
			</PathnameContext.Provider>
		</AppRouterContext.Provider>,
	);
}

describe("chat server render (React development build)", () => {
	it("opts the centered column into the wide-container rule only at the default Appearance width", () => {
		assert.match(renderChat([]), /data-transcript-wide="" class="lh-transcript-column mx-auto w-full px-6/);
		assert.doesNotMatch(renderChat([], 48), /data-transcript-wide/);
		const css = readFileSync(new URL("../app/globals.css", import.meta.url), "utf8");
		assert.match(css, /@container \(min-width: 72rem\)\s*\{\s*\.lh-transcript-column\[data-transcript-wide\]\s*\{[^}]*max-width:\s*1080px;[^}]*clamp\(24px, 7\.5cqw, 120px\)/);
	});
	it("renders an empty teaching chat without throwing", () => {
		assert.match(renderChat([]), /Dev render/);
	});

	it("renders stored GenZ commentary as teaching and notebook cards beside collapsed reasoning", () => {
		const message: LhMessage = {
			...fauxAssistantMessage([internalPlanning, commentary, fauxToolCall("example", {}, { id: "fixture-tool" })], { stopReason: "toolUse" }),
			id: "genz-stored", provider: "genzshop", api: "anthropic-messages", model: "deepseek-v4.1-flash-1017",
		};
		const stored = JSON.stringify(message);
		const html = renderChat([message]).replace(/<!--.*?-->/g, "");
		assert.match(html, /Đúng rồi/);
		assert.match(html, /Ghi vào vở:.*Giải phương trình/);
		assert.match(html, /Vở ghi \(1\)/);
		assert.match(html, /aria-expanded="false"[^>]*><p>AGENT’S THINKING<\/p>/);
		assert.equal((html.match(/AGENT’S THINKING/g) ?? []).length, 1);
		assert.match(html, /data-tex="2x\+4=10 \\Rightarrow x=3"/);
		assert.doesNotMatch(html, /Planning prediction and explanation in Vietnamese|:::notebook/);
		assert.deepEqual(projectView([message]).flatMap(({ parts }) => parts).filter(({ type }) => type === "reasoning").map(({ text }) => text), [internalPlanning.thinking]);
		assert.equal(JSON.stringify(message), stored);
	});
});
