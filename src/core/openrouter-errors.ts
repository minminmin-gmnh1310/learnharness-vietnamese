const paymentError = {
	status: 402,
	message: "OpenRouter (402): Yêu cầu vượt hạn mức token đầu ra hoặc tài khoản không đủ tín dụng. Hãy giảm số token đầu ra tối đa trong Cài đặt hoặc kiểm tra hậu tố :free của mô hình.",
} as const;

const rateError = {
	status: 429,
	message: "OpenRouter (429): Đã chạm giới hạn lượt dùng hoặc hệ thống đang tạm quá tải. Hãy đợi ít phút rồi thử lại. Nếu dùng gói miễn phí, bạn có thể chọn một mô hình :free khác.",
} as const;

export function openRouterRequestError(status: number | undefined) {
	if (status === 402) return paymentError;
	if (status === 429) return rateError;
}

/** Only forward our fixed help text from a worker to a public error surface. */
export function knownOpenRouterError(error: unknown) {
	const message = error instanceof Error ? error.message : error;
	return [paymentError, rateError].find((entry) => entry.message === message);
}
