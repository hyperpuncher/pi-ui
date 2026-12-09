export const MAX_TRANSFER_FILES = 10;
const MAX_TRANSFER_FILE_MIB = 50;
const MAX_TRANSFER_TOTAL_MIB = 100;
export const MAX_TRANSFER_FILE_BYTES = MAX_TRANSFER_FILE_MIB * 1024 * 1024;
export const MAX_TRANSFER_TOTAL_BYTES = MAX_TRANSFER_TOTAL_MIB * 1024 * 1024;

export type TransferredFileErrorCode =
	"too-many-files" | "file-too-large" | "total-too-large";

export interface TransferredFileErrorDetails {
	code: TransferredFileErrorCode;
	message: string;
	status: 400 | 413;
}

export function tooManyFilesError(): TransferredFileErrorDetails {
	return {
		code: "too-many-files",
		message: `Attach at most ${MAX_TRANSFER_FILES} files at a time.`,
		status: 400,
	};
}

export function fileTooLargeError(): TransferredFileErrorDetails {
	return {
		code: "file-too-large",
		message: `Each file must be ${MAX_TRANSFER_FILE_MIB} MiB or smaller. Use @path for larger local files.`,
		status: 413,
	};
}

export function validateTransferredFiles(
	files: readonly { readonly name?: string; readonly size: number }[],
): TransferredFileErrorDetails | undefined {
	if (files.length > MAX_TRANSFER_FILES) return tooManyFilesError();

	let totalBytes = 0;
	for (const file of files) {
		if (file.size > MAX_TRANSFER_FILE_BYTES) return fileTooLargeError();
		totalBytes += file.size;
	}

	if (totalBytes > MAX_TRANSFER_TOTAL_BYTES) {
		return {
			code: "total-too-large",
			message: `Attached files must total ${MAX_TRANSFER_TOTAL_MIB} MiB or less. Use @path for larger local files.`,
			status: 413,
		};
	}
}

export function validateTransferContentLength(
	contentLength: string | null,
): TransferredFileErrorDetails | undefined {
	if (contentLength === null) return;
	const bytes = Number(contentLength);
	if (!Number.isFinite(bytes) || bytes < 0 || bytes <= MAX_TRANSFER_FILE_BYTES) {
		return;
	}
	return fileTooLargeError();
}
