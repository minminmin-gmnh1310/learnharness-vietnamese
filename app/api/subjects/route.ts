import { saveSubject, stores } from "@/src/server";

export const dynamic = "force-dynamic";

export function GET() {
	return Response.json({ subjects: stores.subjectStore.list() });
}

export async function POST(req: Request) {
	const result = saveSubject(await req.json().catch(() => null));
	return result.ok
		? Response.json({ subject: result.value }, { status: 201 })
		: Response.json({ error: result.error }, { status: result.status });
}
