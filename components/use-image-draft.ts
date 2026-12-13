"use client";

import { useMemo, useRef, useState } from "react";
import type { ImageContent } from "@earendil-works/pi-ai";
import { preparePluginSubmissionImage } from "@/src/core";
import { DRAFT_IMAGE_MIMES, MAX_DRAFT_IMAGES, MAX_DRAFT_IMAGE_BYTES } from "./visual-input-state";

type DraftImage = { image: Readonly<ImageContent>; name: string; bytes: number };

function readImage(file: File): Promise<DraftImage> {
	return new Promise((resolve, reject) => {
		const reader = new FileReader();
		reader.onerror = reader.onabort = () => reject(new Error("Không đọc được ảnh đã chọn."));
		reader.onload = () => {
			try {
				const data = String(reader.result).split(",", 2)[1];
				const image = preparePluginSubmissionImage({ type: "image", mimeType: file.type, data });
				resolve({ image, name: file.name || "Ảnh đã dán", bytes: file.size });
			} catch { reject(new Error("Không đọc được ảnh đã chọn.")); }
		};
		reader.readAsDataURL(file);
	});
}

export function useImageDraft(key: string) {
	const [, render] = useState(0);
	const draft = useMemo(() => ({ entries: [] as DraftImage[], error: "", adding: false }), [key]);
	const live = useRef(draft);
	live.current = draft;
	const refresh = () => { if (live.current === draft) render(n => n + 1); };
	const reject = (message: string) => { draft.error = message; refresh(); return false; };
	const remove = (images: readonly Readonly<ImageContent>[]) => {
		draft.entries = draft.entries.filter(entry => !images.includes(entry.image));
		draft.error = "";
		refresh();
	};
	return {
		key, entries: draft.entries, error: draft.error, adding: draft.adding, remove,
		capture: () => draft.entries.map(entry => entry.image),
		async add(files: readonly File[]) {
			if (!files.length || live.current !== draft) return false;
			if (draft.adding) return reject("Đang xử lý ảnh. Hãy thử lại sau.");
			if (draft.entries.length + files.length > MAX_DRAFT_IMAGES) return reject("Mỗi lượt gửi chỉ đính kèm tối đa 4 ảnh.");
			if (draft.entries.reduce((size, entry) => size + entry.bytes, 0) + files.reduce((size, file) => size + file.size, 0) > MAX_DRAFT_IMAGE_BYTES) return reject("Tổng dung lượng ảnh tối đa là 12 MiB.");
			if (files.some(file => !file.size || !DRAFT_IMAGE_MIMES.includes(file.type))) return reject("Hãy dùng ảnh PNG, JPEG, WebP hoặc GIF hợp lệ.");
			draft.adding = true; draft.error = ""; refresh();
			try {
				const entries = await Promise.all(files.map(readImage));
				if (live.current !== draft) return false;
				draft.entries = [...draft.entries, ...entries];
				return true;
			} catch { return reject("Không đính kèm được ảnh. Hãy thử lại."); }
			finally { draft.adding = false; refresh(); }
		},
	};
}

export type ImageDraft = ReturnType<typeof useImageDraft>;
