import { backupHttp } from "@/src/server";

export const dynamic = "force-dynamic";

export function GET() {
	return backupHttp.status();
}

export function PUT(request: Request) {
	return backupHttp.configure(request);
}
