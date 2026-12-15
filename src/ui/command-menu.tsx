import { $, ds, render } from "frag";

import { commandActions } from "#src/commands/actions.ts";
import { appCommandCatalog, type AppCommandMetadata } from "#src/commands/catalog.ts";
import { activeKeybind } from "#src/keybinds.ts";
import { ShortcutKbd } from "#src/ui/keyboard.tsx";

const resetCommandDialogOnOpen = ds<HTMLDialogElement, ToggleEvent>((evt, el) => {
	if (evt.newState === "open") {
		const input = el.querySelector<HTMLInputElement>("search input");
		if (input) {
			input.value = "";
			input.dispatchEvent(new Event("input", { bubbles: true }));
		}
		window.piUi.controls.refresh(el);
	}
});

export function renderCommandMenu(): string {
	return render(
		<dialog
			id="command-dialog"
			class="command-dialog"
			popover="auto"
			aria-label="Command menu"
			data-on:toggle={resetCommandDialogOnOpen}
		>
			<div class="command" tabindex="-1" autofocus>
				<search aria-label="Search commands">
					<label class="sr-only" for="command-input">
						Search commands
					</label>
					<input
						id="command-input"
						type="text"
						placeholder="Type a command or search…"
						autocomplete="off"
						autocorrect="off"
						spellcheck="false"
						aria-autocomplete="list"
						role="combobox"
						aria-expanded="true"
						aria-controls="command-menu"
						data-autofocus-desktop=""
						data-bind:_command-query
						data-on-signal-patch-filter={{ include: /^_commandQuery$/ }}
						data-on-signal-patch={(el) =>
							queueMicrotask(() => {
								const root = el.closest(".command");
								if (root) window.piUi.controls.refresh(root);
							})
						}
					/>
				</search>
				<div role="listbox" id="command-menu" aria-orientation="vertical">
					<div role="group" aria-labelledby="command-menu-heading">
						<span id="command-menu-heading" class="command-group-label">
							Commands
						</span>
						{appCommandCatalog
							.filter((command) => command.id !== "command-palette")
							.map(renderCommandRow)}
					</div>
				</div>
				<p class="command-empty" role="status">
					No commands found.
				</p>
			</div>
		</dialog>,
	);
}

function commandRowId(id: string): string {
	return `command-option-${encodeURIComponent(id)}`;
}

const asyncPickerCommands = new Set(["resume-session", "session-tree"]);

function renderCommandRow(item: AppCommandMetadata) {
	const searchText = `${item.title} ${item.description} ${item.id}`.toLowerCase();
	const shortcut = activeKeybind(item.id);
	return (
		<div
			id={commandRowId(item.id)}
			role="option"
			aria-selected="false"
			tabindex="-1"
			data-keep-command-open={asyncPickerCommands.has(item.id) ? "" : undefined}
			data-attr:hidden={() =>
				!searchText.includes($._commandQuery.trim().toLowerCase())
			}
			data-on:click={commandActions[item.id]}
		>
			<span class="command-item-content">
				<span class="command-item-title">{item.title}</span>
				<span class="command-item-description">{item.description}</span>
			</span>
			{shortcut && (
				<span class="command-item-shortcut">
					<ShortcutKbd shortcut={shortcut} />
				</span>
			)}
		</div>
	);
}
