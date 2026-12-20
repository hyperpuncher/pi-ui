import {
	compile,
	type JsonSchema,
	nullable,
	obj,
	opt,
	type Static,
	str,
} from "@earendil-works/pi-schema";
import {
	type PatchElementsOptions,
	readSignals,
	signalsResponse,
	SignalValidationError,
	sseResponse,
	type SseStream,
	sseStream,
} from "frag/sse";

export type { PatchElementsOptions };
export { readSignals, signalsResponse, SignalValidationError };

export const nonEmptyString = str({ pattern: "\\S" });
export const optionalSignalString = opt(nullable(str()));

export function compileSignalValidator<S extends JsonSchema>(
	schema: S,
): (value: unknown) => Static<S> {
	const { check } = compile(schema);
	return (value: unknown) => {
		if (check(value)) return value;
		throw new SignalValidationError("Invalid Datastar signals.");
	};
}

export function signalSchema<const Props extends Parameters<typeof obj>[0]>(
	props: Props,
) {
	return compileSignalValidator(obj(props, { open: true }));
}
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
