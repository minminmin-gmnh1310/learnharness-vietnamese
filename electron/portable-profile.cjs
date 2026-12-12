const fs = require("node:fs");
const path = require("node:path");

/** The unpacked Windows deployment may point to its local storage root
 * through a sidecar next to the executable. Installed apps use userData. */
function readPortableProfile(executable) {
	const directory = path.dirname(executable);
	let raw;
	try {
		raw = fs.readFileSync(path.join(directory, "elnope-portable.json"), "utf8");
	} catch (error) {
		if (error.code === "ENOENT") return null;
		throw error;
	}
	const config = JSON.parse(raw);
	if (typeof config?.root !== "string" || !config.root.trim()) {
		throw new Error("elnope-portable.json must specify a storage root");
	}
	const root = path.resolve(directory, config.root);
	return {
		data: path.join(root, "data"),
		profile: path.join(root, "profile"),
		temp: path.join(root, "tmp"),
	};
}

const browserProfileAge = 24 * 60 * 60 * 1000;

function createBrowserServiceProfile(temp) {
	return fs.mkdtempSync(path.join(temp, `browser-service-p${process.pid}-`));
}

function removeBrowserServiceProfile(profile) {
	try {
		const stat = fs.lstatSync(profile);
		const resolved = fs.realpathSync.native(profile);
		const temp = fs.realpathSync.native(path.dirname(profile));
		if (!stat.isDirectory() || stat.isSymbolicLink() || path.dirname(resolved) !== temp) return;
		fs.rmSync(resolved, { recursive: true, force: true });
	} catch {
		// Chromium can still hold Windows file handles during shutdown.
	}
}

function browserServiceMayBeRunning(pid) {
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		return error.code !== "ESRCH";
	}
}

async function sweepBrowserServiceProfiles(temp, now = Date.now()) {
	const root = await fs.promises.realpath(temp).catch(() => null);
	if (!root) return;
	const entries = await fs.promises.readdir(root, { withFileTypes: true }).catch(() => []);
	for (const entry of entries) {
		const match = /^browser-service-(?:p([1-9]\d*)-)?[a-z0-9]{6}$/i.exec(entry.name);
		if (!entry.isDirectory() || !match) continue;
		const profile = path.join(root, entry.name);
		try {
			const stat = await fs.promises.lstat(profile);
			if (!stat.isDirectory() || stat.isSymbolicLink() || now - stat.mtimeMs < browserProfileAge) continue;
			if (match[1] && browserServiceMayBeRunning(Number(match[1]))) continue;
			await fs.promises.rm(profile, { recursive: true, force: true });
		} catch {
			// Locked profiles can be retried on a later launch.
		}
	}
}

module.exports = { readPortableProfile, createBrowserServiceProfile, removeBrowserServiceProfile, sweepBrowserServiceProfiles };
