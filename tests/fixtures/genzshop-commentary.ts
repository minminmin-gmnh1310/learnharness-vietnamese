// Wire marker and a synthetic lesson with the same block shape as the gateway.
export const commentarySignature = "EhNjbGlwcm94eS1zaWd3cmFwLXYxIhFjcGE6Y29tbWVudGFyeTp2MQ==";
export const internalPlanning = {
	type: "thinking", thinking: "**Planning prediction and explanation in Vietnamese**", thinkingSignature: "ordinary-reasoning-signature",
} as const;
export const teachingProse = String.raw`Đúng rồi. Trừ 4 ở cả hai vế rồi chia cho 2.

$$2x+4=10 \Rightarrow x=3$$`;
export const notebookMarkup = ":::notebook Giải phương trình\n- Giữ hai vế cân bằng khi biến đổi.\n:::";
export const commentary = {
	type: "thinking", thinking: `${teachingProse}\n\n${notebookMarkup}`, thinkingSignature: commentarySignature,
} as const;
