export interface BackupSettings {
	enabled: boolean;
	directory: string;
	intervalHours: number;
	maxSnapshots: number;
	lastBackupAt: string | null;
	lastBackupError: string | null;
}

export const BACKUP_DEFAULTS: Readonly<BackupSettings> = {
	enabled: false,
	directory: "",
	intervalHours: 24,
	maxSnapshots: 7,
	lastBackupAt: null,
	lastBackupError: null,
};

export function backupSettings(raw: unknown): BackupSettings {
	const value = raw && typeof raw === "object" && !Array.isArray(raw)
		? raw as Partial<BackupSettings>
		: {};
	const directory = typeof value.directory === "string" ? value.directory.trim() : "";
	const integer = (v: unknown, max: number, fallback: number) =>
		typeof v === "number" && Number.isInteger(v) && v >= 1 && v <= max ? v : fallback;
	return {
		enabled: Boolean(directory) && value.enabled === true,
		directory,
		intervalHours: integer(value.intervalHours, 720, BACKUP_DEFAULTS.intervalHours),
		maxSnapshots: integer(value.maxSnapshots, 365, BACKUP_DEFAULTS.maxSnapshots),
		lastBackupAt: typeof value.lastBackupAt === "string" && Number.isFinite(Date.parse(value.lastBackupAt))
			? value.lastBackupAt : null,
		lastBackupError: typeof value.lastBackupError === "string" ? value.lastBackupError.slice(0, 400) : null,
	};
}
