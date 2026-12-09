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

module.exports = { readPortableProfile };
