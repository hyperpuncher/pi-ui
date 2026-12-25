import { $, ds, type Html, render } from "frag";

import { endpoints } from "#src/server/routes/endpoints.ts";
import type { AppTreeEntry } from "#src/state/app-store.ts";
import { DateTime } from "#src/ui/date-time.tsx";

const treeLabelClasses = {
	user: "tree-kind-user",
	assistant: "tree-kind-assistant",
	tool: "tree-kind-tool",
	summary: "tree-kind-summary",
	other: "tree-kind-other",
} satisfies Record<AppTreeEntry["kind"], string>;

/** The tree rows exist only while the dialog is open; a long session has thousands. */
export function renderTreePicker(entries: readonly AppTreeEntry[] = []): string {
	return render(
		<div id="tree-picker">
			<div role="menu" id="tree-menu" class="tree-menu" aria-orientation="vertical">
				<div
					role="group"
					aria-labelledby="tree-menu-heading"
					data-show={() => !$.treeSelectedId}
					data-attr:inert={() => Boolean($.treeSelectedId)}
					data-effect={(el) => {
						const q = $._treeQuery.trim().toLowerCase();
						for (const child of el.children) {
							if (
								child instanceof HTMLElement &&
								child.dataset.treeSearch !== undefined
							) {
								child.hidden =
									q !== "" && !child.dataset.treeSearch.includes(q);
							}
						}
					}}
					data-on:click={(evt) => {
						if (!(evt.target instanceof Element)) return;
						const row =
							evt.target.closest<HTMLElement>("[data-tree-entry-id]");
						if (!row) return;
						$.treeSelectedId = row.dataset.treeEntryId ?? "";
						$.treeCustomSummary = false;
						$._treeQuery = "";
						requestAnimationFrame(() => {
							window.piUi.controls.refresh(
								document.getElementById("tree-dialog") ?? undefined,
							);
							document
								.getElementById("tree-summary-no")
								?.dispatchEvent(
									new MouseEvent("mousemove", { bubbles: true }),
								);
						});
					}}
				>
					<span role="heading" id="tree-menu-heading" class="sr-only">
						Session entries
					</span>
					{entries.map(renderTreeRow)}
				</div>
				<SummaryChoice />
			</div>
			<p class="command-empty" role="status" data-show={() => !$.treeSelectedId}>
				No session entries found.
			</p>
		</div>,
	);
}

function SummaryChoice(): Html {
	return (
		<div
			role="group"
			aria-labelledby="tree-summary-heading"
			data-show={() => $.treeSelectedId}
		>
			<span
				role="heading"
				id="tree-summary-heading"
				data-show={() => !$.treeCustomSummary}
			>
				Summarize branch?
			</span>
			{SummaryOption({
				id: "tree-summary-no",
				label: "No summary",
				action: navigateAction(false),
			})}
			{SummaryOption({ label: "Summarize", action: navigateAction(true) })}
			{SummaryOption({
				label: "Summarize with custom prompt",
				keepOpen: true,
				action: ds(() => {
					$.treeCustomSummary = true;
					queueMicrotask(() =>
						document.getElementById("tree-summary-input")?.focus(),
					);
				}),
			})}
			<label
				class="command-group-label"
				for="tree-summary-input"
				data-show={() => $.treeCustomSummary}
			>
				Summary instructions
			</label>
			<div
				class="input-group tree-summary-input"
				data-show={() => $.treeCustomSummary}
			>
				<input
					id="tree-summary-input"
					placeholder="What should the summary focus on?"
					data-bind:tree-summary-instructions
					data-on:keydown={(evt) => {
						if (evt.key === "Enter" && !evt.isComposing) {
							evt.preventDefault();
							document.getElementById("tree-dialog")?.togglePopover(false);
							ds.post(endpoints.treeNavigate, {
								retry: "never",
								payload: {
									treeEntryId: $.treeSelectedId,
									treeSummarize: true,
									treeSummaryInstructions: $.treeSummaryInstructions,
								},
							});
						}
					}}
				/>
				<button
					type="button"
					class="btn"
					data-align="end"
					data-size="xs"
					data-variant="secondary"
					data-on:click={navigateAction(true, true)}
				>
					Continue
				</button>
			</div>
		</div>
	);
}

function SummaryOption(props: {
	id?: string;
	label: string;
	action: string;
	keepOpen?: boolean;
}) {
	return (
		<div
			id={props.id}
			role="menuitem"
			tabindex="-1"
			data-keep-command-open={props.keepOpen}
			data-show={() => !$.treeCustomSummary}
			data-attr:aria-disabled={() => (!$.treeSelectedId ? "true" : "false")}
			data-on:click={props.action}
		>
			{props.label}
		</div>
	);
}

function navigateAction(summarize: boolean, custom = false): string {
	return custom
		? ds(() => {
				document.getElementById("tree-dialog")?.togglePopover(false);
				ds.post(endpoints.treeNavigate, {
					retry: "never",
					payload: {
						treeEntryId: $.treeSelectedId,
						treeSummarize: summarize,
						treeSummaryInstructions: $.treeSummaryInstructions,
					},
				});
			})
		: ds(() => {
				document.getElementById("tree-dialog")?.togglePopover(false);
				ds.post(endpoints.treeNavigate, {
					retry: "never",
					payload: {
						treeEntryId: $.treeSelectedId,
						treeSummarize: summarize,
						treeSummaryInstructions: "",
					},
				});
			});
}

function renderTreeRow(entry: AppTreeEntry) {
	const haystack =
		`${entry.role} ${entry.text} ${entry.meta} ${entry.label ?? ""}`.toLowerCase();
	return (
		<div
			role="menuitem"
			tabindex="-1"
			class={[
				"tree-row",
				entry.inPath ? "tree-row-path" : "tree-row-muted",
				entry.active && "tree-row-active",
			]}
			aria-current={entry.active && "true"}
			data-keep-command-open
			data-active-tree-row={entry.active}
			data-tree-entry-id={entry.id}
			data-tree-search={haystack}
		>
			<span class="tree-branch">
				<span class="tree-prefix">{entry.prefix}</span>
				<span class="tree-node" aria-hidden="true" />
			</span>
			<span class="tree-kind-cell">
				<span class={`tree-kind ${treeLabelClasses[entry.kind]}`}>
					{entry.role}
				</span>
			</span>
			<span class={["tree-entry-text", entry.kind === "tool" && "tree-entry-tool"]}>
				{entry.label && `[${entry.label}] `}
				{entry.text}
			</span>
			<span class="tree-meta">
				<DateTime
					class="tree-date"
					dateTime={entry.metaTimestamp}
					label={entry.meta}
				/>
			</span>
		</div>
	);
}
