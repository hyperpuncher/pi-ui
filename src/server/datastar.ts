import {
	type PatchElementsOptions,
	sseResponse,
	type SseStream,
	sseStream,
} from "frag/sse";

import type { JsonObject } from "#src/utils/type-guards.ts";

export type { PatchElementsOptions };
export type DatastarStream = Omit<SseStream, "send">;

export function datastarStream(
	onStart: (stream: DatastarStream) => Promise<void> | void,
	options?: { keepalive?: boolean; onAbort?: () => void },
): Response {
	return sseStream(onStart, options);
}
export const datastarResponse = sseResponse;

export function errorResponse(status: number, message: string): Response {
	return Response.json({ error: message }, { status });
}

export function signalsResponse(signals: JsonObject): Response {
	return datastarResponse([{ type: "signals", signals }]);
}
