import type { TranscriptMessage } from "#src/state/transcript-state.ts";

export type AppActivitySummary = {
	duration?: string;
	stepCount: number;
	thoughtCount: number;
	expanded: boolean;
};

/** Domain message combined with renderer-owned presentation metadata. */
/** Tools whose body carries high signal and starts expanded in default mode. */
export function isSignalTool(message: TranscriptMessage): boolean {
	return (
		message.format === "diff" ||
		message.format === "code" ||
		message.state === "error" ||
		Boolean(message.attachments?.some((attachment) => attachment.image)) ||
		(message.state === "running" && Boolean(message.text.trim()))
	);
}

export type AppMessage = TranscriptMessage & {
	activitySummary?: AppActivitySummary;
	/** Running tool step index for live minimal-mode progress. */
	activityStep?: number;
	/** Turn activity start timestamp for live minimal-mode total elapsed timer. */
	activityStartedAt?: Date;
	/** True when this message was appended live in the current session view. */
	entering?: boolean;
	/** True when this message is actively streaming. */
	streaming?: boolean;
	/** Elapsed duration for a completed thought when measurable. */
	thoughtDuration?: string;
	/** True when this thought or tool is shown via an expanded minimal-mode turn. */
	minimalExpanded?: boolean;
	/** True when an individual tool is expanded while compact tool mode is active. */
	toolExpanded?: boolean;
	/** Synthetic IDs (`${message.id}-${call.id}`) of expanded nested tool calls. */
	expandedNestedCallIds?: readonly string[];
	/** Compact summary badge text for collapsed tools (e.g. "+12 -3 · 2 calls"). */
	compactMeta?: string;
	renderedHtml?: string;
	pageUrl?: string;
};
