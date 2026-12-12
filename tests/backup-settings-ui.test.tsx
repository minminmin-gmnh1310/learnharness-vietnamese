import React from "react";
import assert from "node:assert/strict";
import { test } from "node:test";
import { BackupSettings } from "../components/settings/backup-settings.tsx";
import { BACKUP_DEFAULTS } from "../src/core/backup-settings.ts";
import { mountPluginChrome } from "./helpers/plugin-chrome.tsx";

(globalThis as Record<string, unknown>).React = React;

test("configures backup through the folder picker and confirms one-click and uploaded restores", async () => {
	const directory = "D:\\Shared\\Study Backups";
	const snapshot = "elnope-backup-20261209-000000.zip";
	let config = { ...BACKUP_DEFAULTS };
	const snapshots: string[] = [];
	const writes: string[] = [];
	const restored: RequestInit[] = [];
	const fixture = await mountPluginChrome({ activate() {} }, <BackupSettings />, {
		prepareDom(dom) {
			Object.defineProperty(dom.window, "lh", { value: { chooseAttachmentFolder: async () => directory } });
		},
		fetch: async (input, init) => {
			if (input === "/api/backup/status") {
				if (init?.method === "PUT") {
					config = JSON.parse(String(init.body));
					writes.push("settings");
					return Response.json(config);
				}
				return Response.json({ settings: config, snapshots, directoryAvailable: Boolean(config.directory), running: false });
			}
			if (input === "/api/backup/run") {
				writes.push("run");
				snapshots.push(snapshot);
				config.lastBackupAt = "2026-12-09T00:00:00.000Z";
				return Response.json({ snapshot });
			}
			if (input === "/api/backup/restore" && init) {
				restored.push(init);
				return Response.json({ error: "Phiên chat đang chạy." }, { status: 409 });
			}
			return new Response(null, { status: 404 });
		},
	});
	try {
		const button = (label: string) => {
			const found = Array.from(fixture.document.querySelectorAll("button")).find((element) => element.textContent === label);
			assert.ok(found, label);
			return found;
		};
		const toggle = fixture.document.querySelector<HTMLButtonElement>('[role="switch"]')!;
		assert.equal(toggle.disabled, true);
		assert.equal(button("Sao lưu ngay").disabled, true);
		await fixture.click(button("Chọn thư mục"));
		assert.equal(fixture.document.querySelector<HTMLInputElement>('input:not([type="file"])')?.value, directory);
		await fixture.click(toggle);
		assert.equal(toggle.getAttribute("aria-checked"), "true");
		await fixture.click(button("Lưu cài đặt"));
		assert.deepEqual(writes, ["settings"]);
		assert.equal(config.maxSnapshots, 7);
		await fixture.click(button("Sao lưu ngay"));
		assert.deepEqual(writes, ["settings", "run"]);
		assert.match(fixture.document.body.textContent ?? "", /Sao lưu gần nhất/);
		await fixture.click(button("Khôi phục"));
		assert.equal(restored.length, 0);
		assert.match(fixture.document.querySelector('[role="dialog"]')?.textContent ?? "", /bản cứu hộ/);
		await fixture.click(button("Khôi phục dữ liệu"));
		assert.deepEqual(JSON.parse(String(restored[0]?.body)), { snapshot });
		const dialog = fixture.document.querySelector('[role="dialog"]');
		assert.match(dialog?.textContent ?? "", /Phiên chat đang chạy/);
		await fixture.click(button("Hủy"));
		assert.equal(fixture.document.querySelector('[role="dialog"]'), null);
		const upload = fixture.document.querySelector<HTMLInputElement>('[data-testid="backup-upload"]')!;
		const file = new File(["zip data"], "backup.zip", { type: "application/zip" });
		Object.defineProperty(upload, "files", { value: [file] });
		await React.act(async () => {
			upload.dispatchEvent(new window.Event("change", { bubbles: true }));
		});
		assert.match(fixture.document.querySelector('[role="dialog"]')?.textContent ?? "", /backup\.zip/);
		await fixture.click(button("Khôi phục dữ liệu"));
		assert.equal(restored[1]?.body, file);
		assert.deepEqual(restored[1]?.headers, { "Content-Type": "application/zip" });
	} finally { await fixture.close(); }
});

test("backup actions give a Vietnamese error on non-JSON 5xx and empty responses", async () => {
	const config = { ...BACKUP_DEFAULTS, directory: "D:\\Backups" };
	const replies = [new Response("<html>Bad Gateway</html>", { status: 502 }), new Response(null, { status: 204 })];
	const fixture = await mountPluginChrome({ activate() {} }, <BackupSettings initial={config} />, {
		fetch: async input => {
			if (input === "/api/backup/status") {
				return Response.json({ settings: config, snapshots: [], directoryAvailable: true, running: false });
			}
			assert.equal(input, "/api/backup/run");
			return replies.shift()!;
		},
	});
	try {
		const button = [...fixture.document.querySelectorAll("button")].find(({ textContent }) => textContent === "Sao lưu ngay")!;
		for (const remaining of [1, 0]) {
			await fixture.click(button);
			assert.equal(replies.length, remaining);
			assert.equal(button.disabled, false);
			assert.equal(fixture.document.querySelector('[role="alert"]')?.textContent, "Không thể hoàn tất thao tác sao lưu. Hãy thử lại.");
		}
	} finally { await fixture.close(); }
});
