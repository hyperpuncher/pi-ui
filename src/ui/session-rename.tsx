import { $, ds, type Html } from "frag";

import { endpoints } from "#src/server/routes/endpoints.ts";
import type { AppSessionSummary } from "#src/state/app-store.ts";

export function SessionSidebarRenameTitle(props: {
	session: AppSessionSummary;
	current: boolean;
}): Html {
	return (
		<span
			class={["session-rename", !props.current && "session-rename-inactive"]}
			data-session-rename-title
			data-on:click__stop={props.current && "true"}
			data-on:dblclick__prevent__stop={
				props.current &&
				(() => {
					$.sessionRenamePath = props.session.path;
					$.sessionRenameTitle = props.session.title;
				})
			}
		>
			<span class="session-rename-title">{props.session.title}</span>
		</span>
	);
}

export function SessionSidebarRenameHost(): Html {
	return (
		<div
			hidden
			data-ref:_session-rename-host
			data-effect={() => {
				const path = $.sessionRenamePath;
				const input = $._sessionRenameInput;
				const host = $._sessionRenameHost;
				const prev = input.parentElement;
				if (prev && prev !== host) {
					prev.removeAttribute("data-ignore-morph");
					prev.querySelector<HTMLElement>(
						".session-rename-title",
					)?.style.removeProperty("display");
					host.append(input);
				}
				if (
					!path ||
					document.getElementById("session-dialog")?.matches(":popover-open")
				) {
					return;
				}
				const row = document
					.getElementById("session-sidebar-content")
					?.querySelector(`[data-session-path="${CSS.escape(path)}"]`)
					?.closest(".session-sidebar-row");
				const slot = row?.querySelector(".session-rename");
				if (!slot) return;
				slot.setAttribute("data-ignore-morph", "");
				const title = slot.querySelector<HTMLElement>(".session-rename-title");
				if (title) title.style.display = "none";
				input.dataset.originalTitle = title?.textContent ?? "";
				input.setAttribute(
					"aria-label",
					`Rename session ${input.dataset.originalTitle}`,
				);
				slot.append(input);
				queueMicrotask(() => {
					if (input.checkVisibility()) {
						input.focus();
						input.select();
					}
				});
			}}
		>
			<input
				type="text"
				class="session-rename-input"
				maxlength="96"
				data-ref:_session-rename-input
				data-session-rename-input
				data-bind:session-rename-title
				data-indicator:_session-renaming
				data-attr:disabled={() => $._sessionRenaming}
				data-on:click__stop="true"
				data-on:dblclick__stop="true"
				data-on:keydown__stop={(evt, el) => {
					if (evt.key === "Enter" && !evt.isComposing) {
						evt.preventDefault();
						el.blur();
					} else if (evt.key === "Escape") {
						evt.preventDefault();
						$.sessionRenamePath = "";
						$.sessionRenameTitle = "";
						el.blur();
					}
				}}
				data-on:blur={(_, el) => {
					if ($.sessionRenamePath) {
						const nextTitle = $.sessionRenameTitle.trim();
						if (nextTitle && nextTitle !== (el.dataset.originalTitle ?? "")) {
							ds.post(endpoints.sessionsRename, {
								payload: {
									sessionRenamePath: $.sessionRenamePath,
									sessionRenameTitle: nextTitle,
								},
							});
						} else {
							$.sessionRenamePath = "";
							$.sessionRenameTitle = "";
						}
					}
				}}
			/>
		</div>
	);
}

export function SessionRenameTitle(props: {
	session: AppSessionSummary;
	current?: boolean;
}): Html {
	const current = props.current ?? true;
	return (
		<span
			class={["session-rename", !current && "session-rename-inactive"]}
			data-session-rename-title
			data-on:click__stop={current && "true"}
			data-on:dblclick__prevent__stop={
				current &&
				(() => {
					$.sessionRenamePath = props.session.path;
					$.sessionRenameTitle = props.session.title;
				})
			}
		>
			<span
				class="session-rename-title"
				data-show={() => $.sessionRenamePath !== props.session.path}
			>
				{props.session.title}
			</span>
			<input
				type="text"
				class="session-rename-input"
				style="display: none"
				aria-label={`Rename session ${props.session.title}`}
				maxlength="96"
				data-session-rename-input
				data-show={() => $.sessionRenamePath === props.session.path}
				data-effect={(el) => {
					if ($.sessionRenamePath === props.session.path) {
						queueMicrotask(() => {
							if (el.checkVisibility()) {
								el.focus();
								el.select();
							}
						});
					}
				}}
				data-bind:session-rename-title
				data-indicator:_session-renaming
				data-attr:disabled={() => $._sessionRenaming}
				data-on:click__stop="true"
				data-on:dblclick__stop="true"
				data-on:keydown__stop={(evt, el) => {
					if (evt.key === "Enter" && !evt.isComposing) {
						evt.preventDefault();
						el.blur();
					} else if (evt.key === "Escape") {
						evt.preventDefault();
						$.sessionRenamePath = "";
						$.sessionRenameTitle = "";
						el.blur();
					}
				}}
				data-on:blur={() => {
					if ($.sessionRenamePath === props.session.path) {
						const nextTitle = $.sessionRenameTitle.trim();
						if (nextTitle && nextTitle !== props.session.title) {
							ds.post(endpoints.sessionsRename, {
								payload: {
									sessionRenamePath: $.sessionRenamePath,
									sessionRenameTitle: nextTitle,
								},
							});
						} else {
							$.sessionRenamePath = "";
							$.sessionRenameTitle = "";
						}
					}
				}}
			/>
		</span>
	);
}
