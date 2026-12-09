import { test } from "bun:test";
import { readdir, rm, stat } from "node:fs/promises";

import { sanitizeFileName, TransferredFileStore } from "#src/server/transferred-files.ts";
import {
	MAX_TRANSFER_FILE_BYTES,
	MAX_TRANSFER_FILES,
	MAX_TRANSFER_TOTAL_BYTES,
	validateTransferContentLength,
	validateTransferredFiles,
} from "#src/utils/transfer-limits.ts";
import { assert, assertEquals, assertRejects } from "#testing/assertions";
import { makeTempDir } from "#testing/temp";

test("transfer limits enforce exact boundaries and reject one byte or file over", () => {
	assertEquals(validateTransferredFiles([]), undefined);
	assertEquals(
		validateTransferredFiles(
			Array.from({ length: MAX_TRANSFER_FILES }, (_, index) => ({
				size: index === 0 ? MAX_TRANSFER_FILE_BYTES : 0,
			})),
		),
		undefined,
	);
	assertEquals(
		validateTransferredFiles([
			{ size: MAX_TRANSFER_FILE_BYTES },
			{ size: MAX_TRANSFER_TOTAL_BYTES - MAX_TRANSFER_FILE_BYTES },
		]),
		undefined,
	);
	assertEquals(
		validateTransferredFiles(
			Array.from({ length: MAX_TRANSFER_FILES + 1 }, () => ({ size: 0 })),
		)?.code,
		"too-many-files",
	);
	assertEquals(
		validateTransferredFiles([{ size: MAX_TRANSFER_FILE_BYTES + 1 }])?.code,
		"file-too-large",
	);
	assertEquals(
		validateTransferredFiles([
			{ size: MAX_TRANSFER_FILE_BYTES },
			{ size: MAX_TRANSFER_TOTAL_BYTES - MAX_TRANSFER_FILE_BYTES },
			{ size: 1 },
		])?.code,
		"total-too-large",
	);
	assertEquals(validateTransferContentLength(null), undefined);
	assertEquals(
		validateTransferContentLength(String(MAX_TRANSFER_FILE_BYTES)),
		undefined,
	);
	assertEquals(
		validateTransferContentLength(String(MAX_TRANSFER_FILE_BYTES + 1))?.code,
		"file-too-large",
	);
});

test("store streams collision-safe files to disk, tracks ownership, and disposes cleanly", async () => {
	await withTempRoot(async (tempRoot) => {
		const sibling = `${tempRoot}/keep.txt`;
		await Bun.write(sibling, "keep");
		const store = await TransferredFileStore.create({ tempRoot });
		try {
			const first = await store.importStream(
				"../same name?.txt",
				streamOf(["hello ", "stream"]),
				"12",
			);
			const second = await store.importStream(
				"../same name?.txt",
				streamOf(["second"]),
				"6",
			);
			assert(first !== second, "Expected unique imported paths");
			for (const path of [first, second]) {
				assertEquals(store.hasOwnedPath(path), true);
				assert(
					path.startsWith(`${store.rootPath}/`),
					"Expected imports inside the owned root",
				);
				assert(
					path.endsWith(`-${sanitizeFileName("../same name?.txt")}`),
					"Expected a sanitized basename",
				);
			}
			assertEquals(store.hasOwnedPath("/etc/passwd"), false);
			assertEquals(await Bun.file(first).text(), "hello stream");
			assertEquals(await Bun.file(second).text(), "second");

			const emptyPath = await store.importStream("empty.txt", null, "0");
			assertEquals(store.hasOwnedPath(emptyPath), true);
			assertEquals((await stat(emptyPath)).size, 0);
		} finally {
			await store.dispose();
			await store.dispose();
		}

		await stat(sibling);
		await assertRejects(() => stat(store.rootPath));
	});
});

test("store rejects oversized streams before reading and removes partial files on failure", async () => {
	await withTempRoot(async (tempRoot) => {
		const store = await TransferredFileStore.create({ tempRoot });
		try {
			let read = false;
			const unreadStream = new ReadableStream<Uint8Array>(
				{
					pull() {
						read = true;
					},
				},
				{ highWaterMark: 0 },
			);
			await assertRejects(() =>
				store.importStream(
					"huge.bin",
					unreadStream,
					String(MAX_TRANSFER_FILE_BYTES + 1),
				),
			);
			assert(!read, "Expected content-length rejection before reading stream");
			assertEquals(await readdir(store.rootPath), []);

			const failingStream = new ReadableStream<Uint8Array>({
				start(controller) {
					controller.enqueue(new TextEncoder().encode("partial"));
					controller.error(new Error("disconnect"));
				},
			});
			await assertRejects(() => store.importStream("broken.bin", failingStream));
			assertEquals(await readdir(store.rootPath), []);
		} finally {
			await store.dispose();
		}
	});
});

function streamOf(chunks: readonly string[]): ReadableStream<Uint8Array> {
	const encoder = new TextEncoder();
	return new ReadableStream<Uint8Array>({
		start(controller) {
			for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
			controller.close();
		},
	});
}

async function withTempRoot(callback: (path: string) => Promise<void>): Promise<void> {
	const path = await makeTempDir({ prefix: "pi-ui-transfer-test-" });
	try {
		await callback(path);
	} finally {
		await rm(path, { recursive: true, force: true });
	}
}
