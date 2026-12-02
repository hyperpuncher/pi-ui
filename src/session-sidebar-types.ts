import { clamp } from "#src/utils/clamp.ts";
import {
	isBoolean,
	isNumber,
	isRecord,
	type JsonRecord,
} from "#src/utils/type-guards.ts";

export const sessionSidebarWidthMin = 224;
export const sessionSidebarWidthMax = 384;
export const sessionSidebarArchiveAfterDaysMin = 1;
export const sessionSidebarArchiveAfterDaysMax = 365;

export type SessionSidebarConfig = Readonly<{
	archive: boolean;
	archiveAfterDays: number;
	open: boolean;
	width: number;
}>;

export type SessionSidebarPreferences = Partial<SessionSidebarConfig>;

export const defaultSessionSidebarConfig: SessionSidebarConfig = {
	archive: true,
	archiveAfterDays: 1,
	open: true,
	width: 288,
};

/** Keeps only valid, clamped preference values so partial updates can merge. */
export function normalizeSessionSidebarPreferences<Value>(
	value: Value,
): SessionSidebarPreferences {
	if (!isRecord(value)) return {};
	return {
		open: isBoolean(value.open) ? value.open : undefined,
		width: clampedNumber(value.width, sessionSidebarWidthMin, sessionSidebarWidthMax),
		archive: isBoolean(value.archive) ? value.archive : undefined,
		archiveAfterDays: clampedNumber(
			value.archiveAfterDays,
			sessionSidebarArchiveAfterDaysMin,
			sessionSidebarArchiveAfterDaysMax,
		),
	};
}

export function mergeSessionSidebarConfig(
	current: SessionSidebarConfig,
	incoming: SessionSidebarPreferences,
): SessionSidebarConfig {
	return {
		archive: incoming.archive ?? current.archive,
		archiveAfterDays: incoming.archiveAfterDays ?? current.archiveAfterDays,
		open: incoming.open ?? current.open,
		width: incoming.width ?? current.width,
	};
}

export function parseSessionSidebarConfig<Value>(value: Value): SessionSidebarConfig {
	return mergeSessionSidebarConfig(
		defaultSessionSidebarConfig,
		normalizeSessionSidebarPreferences(value),
	);
}

function clampedNumber(
	value: JsonRecord[string],
	min: number,
	max: number,
): number | undefined {
	return isNumber(value) ? clamp(Math.round(value), min, max) : undefined;
}
