import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { isNotFound } from "#src/utils/fs-errors.ts";
import {
	fileTooLargeError,
	MAX_TRANSFER_FILE_BYTES,
	type TransferredFileErrorCode,
	type TransferredFileErrorDetails,
	validateTransferContentLength,
} from "#src/utils/transfer-limits.ts";

export class TransferredFileError extends Error {
	readonly code: TransferredFileErrorCode;
	readonly status: 400 | 413;

	constructor(details: TransferredFileErrorDetails) {
		super(details.message);
		this.name = "TransferredFileError";
		this.code = details.code;
		this.status = details.status;
	}
}

export class TransferredFileStore {
	readonly rootPath: string;
	readonly #paths = new Set<string>();
	#disposed = false;

	private constructor(rootPath: string) {
		this.rootPath = rootPath;
	}

	static async create(
		options: { tempRoot?: string } = {},
	): Promise<TransferredFileStore> {
		const rootPath = await mkdtemp(
			join(options.tempRoot ?? tmpdir(), "pi-ui-transfers-"),
		);
		return new TransferredFileStore(rootPath);
	}

	hasOwnedPath(path: string): boolean {
		return !this.#disposed && this.#paths.has(path);
	}

	async importStream(
		name: string,
		body: ReadableStream<Uint8Array> | null,
		contentLength: string | null = null,
	): Promise<string> {
		if (this.#disposed) throw new Error("Transferred file store is disposed");
		const contentLengthError = validateTransferContentLength(contentLength);
		if (contentLengthError) throw new TransferredFileError(contentLengthError);

		const path = join(
			this.rootPath,
			`file-${crypto.randomUUID()}-${sanitizeFileName(name || "pasted-file")}`,
		);
		this.#paths.add(path);

		const writer = Bun.file(path).writer({ highWaterMark: 1024 * 1024 });
		let written = 0;
		let ended = false;
		try {
			if (body) {
				for await (const chunk of body) {
					written += chunk.byteLength;
					if (written > MAX_TRANSFER_FILE_BYTES) {
						throw new TransferredFileError(fileTooLargeError());
					}
					await writer.write(chunk);
				}
			}
			ended = true;
			await writer.end();
			return path;
		} catch (error) {
			if (!ended) {
				await Promise.resolve(writer.end()).catch(() => undefined);
			}
			await this.#removeOwnedFile(path);
			throw error;
		}
	}

	async dispose(): Promise<void> {
		if (this.#disposed) return;
		this.#disposed = true;
		this.#paths.clear();
		try {
			await rm(this.rootPath, { recursive: true });
		} catch (error) {
			if (!isNotFound(error)) throw error;
		}
	}

	async #removeOwnedFile(path: string): Promise<void> {
		if (!this.#paths.delete(path)) return;
		try {
			await Bun.file(path).delete();
		} catch (error) {
			if (!isNotFound(error)) throw error;
		}
	}
}

export function sanitizeFileName(name: string): string {
	return (
		name
			.replace(/[^A-Za-z0-9._-]+/g, "-")
			.replace(/^-+|-+$/g, "")
			.slice(0, 120) || "pasted-file"
	);
}
