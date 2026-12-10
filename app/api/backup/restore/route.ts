import { backupHttp } from "@/src/server";

export function POST(request: Request) {
	return backupHttp.restore(request);
}
