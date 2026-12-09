import assert from "node:assert/strict";
import { test } from "node:test";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { collectSessionNotebookNotes, compileSessionNotebookMarkdown, extractNotebookNotes } from "../src/core/notebook-notes.ts";
import { newUserMessage, type LhMessage } from "../src/core/native-messages.ts";

test("extracts complete notebook blocks without changing prose or LaTeX", () => {
	const tex = String.raw`\frac{a}{b} = \sqrt{x}`;
	const noteBody = `- **Ý cốt lõi:** $${tex}$\r\n\r\n$$\r\n${tex}\r\n$$`;
	const content = `Trước ghi chú.\r\n\r\n:::notebook Phân số\r\n${noteBody}\r\n:::\r\n\r\nGiữa hai phần.\n:::notebook Căn bậc hai\n- Kiểm tra điều kiện trước.\n:::\nSau ghi chú.`;
	assert.deepEqual(extractNotebookNotes(content), {
		bodyMarkdown: "Trước ghi chú.\r\n\r\n\r\nGiữa hai phần.\nSau ghi chú.",
		notes: [
			{ title: "Phân số", markdown: noteBody },
			{ title: "Căn bậc hai", markdown: "- Kiểm tra điều kiện trước." },
		],
	});
});

test("leaves absent, unfinished, empty and literal notebook syntax in the body", () => {
	const literalExamples = [
		"Một lời giải bình thường.",
		":::notebook Đang viết\n- Dở dang...",
		":::notebook Ghi chú rỗng\n\t\n:::",
		"```markdown\n:::notebook Ví dụ\n- Dòng trong code\n:::\n```",
		"~~~md\n:::notebook Ví dụ\n- Dòng trong code\n:::\n~~~",
		"$$\n:::notebook Nội dung thô\n:::\n$$",
		"\\[\n:::notebook Nội dung thô\n:::\n\\]",
	];
	for (const content of literalExamples) {
		assert.deepEqual(extractNotebookNotes(content), { bodyMarkdown: content, notes: [] });
	}
	const code = "```text\n:::\n:::notebook Ví dụ\n```";
	const content = `${literalExamples[3]}\n\n:::notebook Tách đúng phạm vi\n${code}\n:::\n:::notebook Chưa xong\nĐang viết`;
	assert.deepEqual(extractNotebookNotes(content), {
		bodyMarkdown: `${literalExamples[3]}\n\n:::notebook Chưa xong\nĐang viết`,
		notes: [{ title: "Tách đúng phạm vi", markdown: code }],
	});
});

test("collects full assistant history in chronological order and compiles a Markdown document", () => {
	const block = (title: string, markdown: string) => `:::notebook ${title}\n${markdown}\n:::`;
	const variance = String.raw`- $\operatorname{Var}(X)$ đo độ phân tán.`;
	const oldest: LhMessage = { ...fauxAssistantMessage(block("Giá trị kỳ vọng", "- $E[X]$ là kỳ vọng.")), id: "first" };
	const replies = Array.from({ length: 25 }, () => newUserMessage(block("Của người học", "- Bỏ qua.")));
	const last: LhMessage = {
		...fauxAssistantMessage("Đúng rồi."), id: "last", stopReason: "toolUse",
		content: [
			{ type: "thinking", thinking: block("Suy nghĩ", "- Bỏ qua.") },
			fauxToolCall("send_to_user", { message: block("Phương sai", variance) }, { id: "sent" }),
			fauxToolCall("send_to_user", { message: block("Gửi lỗi", "- Bỏ qua.") }, { id: "failed" }),
		],
	};
	const failure: LhMessage = {
		role: "toolResult", id: "result", toolName: "send_to_user", toolCallId: "failed", isError: true, timestamp: 0, content: [],
	};
	const notes = collectSessionNotebookNotes([oldest, ...replies, last, failure]);
	assert.deepEqual(notes.map(({ title }) => title), ["Giá trị kỳ vọng", "Phương sai"]);
	assert.equal(compileSessionNotebookMarkdown({ sessionTitle: "Đại lượng [ngẫu nhiên]\nÔn tập", subjectName: "Xác suất", notes }),
		`# Vở ghi: Đại lượng \\[ngẫu nhiên\\] Ôn tập\n\n**Môn học:** Xác suất\n\n## 1. Giá trị kỳ vọng\n\n- $E[X]$ là kỳ vọng.\n\n## 2. Phương sai\n\n${variance}\n`);
	assert.equal(compileSessionNotebookMarkdown({ sessionTitle: "Ôn tập", notes: [] }), "# Vở ghi: Ôn tập\n");
});
