import type { AssistantMessage } from "@earendil-works/pi-ai";
import { GENZSHOP_PROVIDER } from "./auth-keys.ts";

// Base64 envelope with cliproxy-sigwrap-v1 and cpa:commentary:v1, observed
// both on the gateway's wire and in stored GenZ Shop Messages responses.
const COMMENTARY_SIGNATURE = "EhNjbGlwcm94eS1zaWd3cmFwLXYxIhFjcGE6Y29tbWVudGFyeTp2MQ==";

/** Recover a gateway's public commentary from a completed response.
 * Keep content positions stable for tool-call and plugin annotations. */
export function genzshopVisibleContent(
	message: Pick<AssistantMessage, "provider" | "api" | "content" | "stopReason">,
): AssistantMessage["content"] {
	const { content } = message;
	if (message.provider !== GENZSHOP_PROVIDER.id || message.api !== "anthropic-messages"
		|| message.stopReason === "aborted" || message.stopReason === "error" || !Array.isArray(content)
		|| content.some((block) => block.type === "text" && block.text.trim())) return content;

	let visible: AssistantMessage["content"] | undefined;
	for (const [index, block] of content.entries()) {
		if (block.type !== "thinking" || block.redacted || block.thinkingSignature !== COMMENTARY_SIGNATURE
			|| !block.thinking.trim()) continue;
		visible ??= [...content];
		visible[index] = { type: "text", text: block.thinking };
	}
	return visible ?? content;
}
