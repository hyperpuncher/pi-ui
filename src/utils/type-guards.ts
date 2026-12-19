// property values stay unknown until a field guard checks them.
export type JsonRecord = Record<string, unknown>;
export type JsonValue =
	boolean | number | string | null | readonly JsonValue[] | JsonObject;
export type JsonObject = { [key: string]: JsonValue };

export function isString(value: unknown): value is string {
	return typeof value === "string";
}

export function isNumber(value: unknown): value is number {
	return typeof value === "number" && Number.isFinite(value);
}

export function isBoolean(value: unknown): value is boolean {
	return typeof value === "boolean";
}

export function isRecord(value: unknown): value is JsonRecord {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isJsonObject(value: JsonValue | undefined): value is JsonObject {
	return isRecord(value);
}

export function asRecord(value: unknown): JsonRecord | undefined {
	return isRecord(value) ? value : undefined;
}
