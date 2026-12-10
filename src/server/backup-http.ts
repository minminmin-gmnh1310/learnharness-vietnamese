import { BackupFailure } from "./backup.ts";
import { InvalidBackup, MAX_BACKUP_BYTES } from "./backup-zip.ts";
import { record } from "./backup-data.ts";
import { backups } from "./backup-runtime.ts";
import { readBoundedJson } from "./custom-provider-body.ts";
import { apiRequestRefusal } from "./desktop-access.ts";

async function backupResponse(operation: () => unknown | Promise<unknown>): Promise<Response> {
	try { return Response.json(await operation(), { headers: { "Cache-Control": "no-store" } }); }
	catch (error) {
		if (error instanceof BackupFailure || error instanceof InvalidBackup) {
			return Response.json({ error: error.message }, { status: error instanceof BackupFailure ? error.status : 400 });
		}
		console.error("[backup] request failed:", (error as NodeJS.ErrnoException).code ?? "unknown");
		return Response.json({ error: "Thao tác sao lưu hoặc khôi phục chưa hoàn tất." }, { status: 500 });
	}
}

async function receiveBackupZip(request: Request): Promise<Buffer> {
	if (Number(request.headers.get("content-length")) > MAX_BACKUP_BYTES) {
		void request.body?.cancel().catch(() => undefined);
		throw new InvalidBackup();
	}
	const reader = request.body?.getReader();
	if (!reader) throw new InvalidBackup();
	try {
		const chunks: Uint8Array[] = [];
		let length = 0;
		for (;;) {
			const { done, value } = await reader.read();
			if (done) break;
			length += value.byteLength;
			if (length > MAX_BACKUP_BYTES) throw new InvalidBackup();
			chunks.push(value);
		}
		return Buffer.concat(chunks, length);
	} finally {
		void reader.cancel().catch(() => undefined);
		reader.releaseLock();
	}
}

export const backupHttp = {
	status: () => backupResponse(backups.status),
	configure: (request: Request) => backupResponse(async () =>
		backups.configure(await readBoundedJson(request, 32 * 1024).catch(() => null))),
	run: () => backupResponse(backups.run),
	restore(request: Request) {
		// The Proxy's request clone would truncate a full-size archive.
		const refusal = apiRequestRefusal(request);
		if (refusal) return Response.json({ error: refusal }, { status: 403, headers: { "Cache-Control": "no-store" } });
		return backupResponse(async () => {
			if (request.headers.get("content-type") === "application/zip") {
				return backups.restore(await receiveBackupZip(request));
			}
			const body = await readBoundedJson(request, 4096).catch(() => null);
			if (!record(body) || typeof body.snapshot !== "string") throw new InvalidBackup();
			return backups.restore(body.snapshot);
		});
	},
};
