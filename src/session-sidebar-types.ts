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
export const sessionWorkspaceSortValues = ["name", "recent"] as const;
export type SessionWorkspaceSort = (typeof sessionWorkspaceSortValues)[number];
const archiveWorkspacePrefix = "session-sidebar-archive-ws-";

/** Stable DOM and persistence ID for a sidebar workspace group. */
export function sessionWorkspaceGroupId(key: string, archived: boolean): string {
	return `${archived ? archiveWorkspacePrefix : "session-sidebar-ws-"}${encodeURIComponent(key)}`;
}

/** Page size for incremental loading within a workspace group. */
export function sessionWorkspacePageSize(groupId: string): number {
	return groupId.startsWith(archiveWorkspacePrefix) ? 10 : 30;
}

export type SessionSidebarConfig = Readonly<{
	archive: boolean;
	archiveAfterDays: number;
	groupByWorkspace: boolean;
	open: boolean;
	width: number;
	workspaceSort: SessionWorkspaceSort;
}>;

export type SessionSidebarPreferences = Partial<SessionSidebarConfig>;

export const defaultSessionSidebarConfig: SessionSidebarConfig = {
	archive: true,
	archiveAfterDays: 1,
	groupByWorkspace: true,
	open: true,
	width: 288,
	workspaceSort: "name",
};

function isSessionWorkspaceSort(value: unknown): value is SessionWorkspaceSort {
	return value === "name" || value === "recent";
}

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
		groupByWorkspace: isBoolean(value.groupByWorkspace)
			? value.groupByWorkspace
			: undefined,
		workspaceSort: isSessionWorkspaceSort(value.workspaceSort)
			? value.workspaceSort
			: undefined,
	};
}

export function mergeSessionSidebarConfig(
	current: SessionSidebarConfig,
	incoming: SessionSidebarPreferences,
): SessionSidebarConfig {
	return {
		archive: incoming.archive ?? current.archive,
		archiveAfterDays: incoming.archiveAfterDays ?? current.archiveAfterDays,
		groupByWorkspace: incoming.groupByWorkspace ?? current.groupByWorkspace,
		open: incoming.open ?? current.open,
		width: incoming.width ?? current.width,
		workspaceSort: incoming.workspaceSort ?? current.workspaceSort,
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
