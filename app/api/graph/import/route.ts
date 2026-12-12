/** Documents stay available to the tutor through Subject and session attachments. */
export function POST() {
	return Response.json({ error: "Tài liệu được đọc trong phiên học. Graph chỉ ghi kiến thức đã học." }, { status: 410 });
}
