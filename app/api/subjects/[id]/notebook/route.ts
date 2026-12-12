import { readSubjectNotebook } from "@/src/server";

export const dynamic = "force-dynamic";

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
	const snapshot = readSubjectNotebook((await params).id);
	return snapshot ? Response.json(snapshot) : Response.json({ error: "Không tìm thấy môn học." }, { status: 404 });
}
