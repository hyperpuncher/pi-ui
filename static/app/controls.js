const commandSelector = ".command";
const menuPopoverSelector = "[popover][role='menu']";
const movementKeys = new Set(["ArrowDown", "ArrowUp", "Home", "End"]);
const verticalMovementKeys = new Set(["ArrowDown", "ArrowUp"]);

export function bindControls() {
	document.addEventListener("keydown", handleKeydown);
	document.addEventListener("mousemove", handlePointerMove);
	document.addEventListener("click", handleClick);
	document.addEventListener("toggle", handleToggle, true);
	refreshControls();
}

function handleToggle(event) {
	if (event.newState !== "open" || !(event.target instanceof HTMLElement)) return;
	if (!window.matchMedia("(hover: hover) and (pointer: fine)").matches) return;
	const target = event.target.querySelector("[data-autofocus-desktop]");
	if (target instanceof HTMLElement) target.focus({ preventScroll: true });
}

export function refreshControls(root = document, options = {}) {
	for (const command of controlsIn(root, commandSelector))
		refreshCommand(command, options);
}

function controlsIn(root, selector) {
	const controls = [];
	if (!root) return controls;
	if (root instanceof Element && root.matches(selector)) controls.push(root);
	for (const element of root.querySelectorAll?.(selector) ?? []) controls.push(element);
	return controls;
}

function commandParts(command) {
	return {
		input: command.querySelector("search input"),
		menu: command.querySelector('[role="listbox"], [role="menu"]'),
	};
}

function commandItems(menu) {
	return [...menu.querySelectorAll('[role="option"], [role="menuitem"]')].filter(
		(item) => item instanceof HTMLElement && !isDisabled(item),
	);
}

function visibleCommandItems(command) {
	const { menu } = commandParts(command);
	if (!(menu instanceof HTMLElement)) return [];
	return commandItems(menu).filter((item) => !item.hidden && item.checkVisibility());
}

function refreshCommand(command, { resetScroll = true } = {}) {
	const { input, menu } = commandParts(command);
	if (!(input instanceof HTMLInputElement) || !(menu instanceof HTMLElement)) return;
	const items = visibleCommandItems(command);
	if (resetScroll) {
		menu.scrollTop = 0;
		activateCommandItem(command, items[0]);
		return;
	}
	// Keep the current choice when the list only grows, so appending rows does
	// not move the keyboard selection away from what the user already picked.
	activateCommandItem(
		command,
		items.find((item) => item.classList.contains("active")) ?? items[0],
	);
}

export function activateCommandItem(command, active) {
	const { input, menu } = commandParts(command);
	if (!(input instanceof HTMLInputElement) || !(menu instanceof HTMLElement)) return;
	for (const item of menu.querySelectorAll(
		'[role="option"].active, [role="menuitem"].active',
	)) {
		item.classList.remove("active");
	}
	if (active instanceof HTMLElement) {
		active.classList.add("active");
		if (active.id) input.setAttribute("aria-activedescendant", active.id);
		else input.removeAttribute("aria-activedescendant");
	} else {
		input.removeAttribute("aria-activedescendant");
	}
}

function moveCommand(command, key) {
	const items = visibleCommandItems(command);
	if (items.length === 0) return;
	const active = items.findIndex((item) => item.classList.contains("active"));
	let index = active;
	if (key === "ArrowDown") index = Math.min(active + 1, items.length - 1);
	if (key === "ArrowUp") index = Math.max(active < 0 ? 0 : active - 1, 0);
	if (key === "Home") index = 0;
	if (key === "End") index = items.length - 1;
	const item = items[index];
	activateCommandItem(command, item);
	item?.scrollIntoView({ block: "nearest" });
}

function menuPopoverItems(popover) {
	return [...popover.querySelectorAll('[role^="menuitem"]')].filter(
		(item) =>
			item instanceof HTMLElement && item.checkVisibility() && !isDisabled(item),
	);
}

function moveInMenuPopover(popover, key) {
	const items = menuPopoverItems(popover);
	if (items.length === 0) return;
	const active = items.indexOf(document.activeElement);
	let index = active;
	if (key === "ArrowDown") index = Math.min(active + 1, items.length - 1);
	if (key === "ArrowUp")
		index = active < 0 ? items.length - 1 : Math.max(active - 1, 0);
	if (key === "Home") index = 0;
	if (key === "End") index = items.length - 1;
	items[index]?.focus({ preventScroll: true });
}

function handleKeydown(event) {
	if (!(event.target instanceof Element)) return;
	const command = event.target.closest(commandSelector);
	if (command instanceof HTMLElement && event.target.matches("search input")) {
		if (event.isComposing) return;
		if (event.key === "Enter" && !event.ctrlKey && !event.metaKey && !event.altKey) {
			const active = visibleCommandItems(command).find((item) =>
				item.classList.contains("active"),
			);
			if (active) {
				event.preventDefault();
				active.click();
			}
			return;
		}
		if (
			event.key === "Escape" &&
			event.target instanceof HTMLInputElement &&
			event.target.value
		) {
			event.preventDefault();
			event.target.value = "";
			event.target.dispatchEvent(new Event("input", { bubbles: true }));
			return;
		}
		if (movementKeys.has(event.key)) {
			event.preventDefault();
			moveCommand(command, event.key);
			return;
		}
	}

	const menuPopover = event.target.closest(menuPopoverSelector);
	if (menuPopover instanceof HTMLElement) {
		if (event.key === "Tab") menuPopover.hidePopover();
		if (movementKeys.has(event.key)) {
			event.preventDefault();
			moveInMenuPopover(menuPopover, event.key);
		}
		return;
	}

	if (!(event.target instanceof HTMLButtonElement)) return;
	const target = event.target.popoverTargetElement;
	if (target?.matches(menuPopoverSelector) && verticalMovementKeys.has(event.key)) {
		event.preventDefault();
		event.target.click();
		const items = menuPopoverItems(target);
		const item = event.key === "ArrowUp" ? items.at(-1) : items[0];
		item?.focus({ preventScroll: true });
	}
}

function handlePointerMove(event) {
	if (!(event.target instanceof Element)) return;
	const commandItem =
		event.target.closest('[role="option"], [role="menuitem"]') ??
		event.target
			.closest("[data-command-row]")
			?.querySelector('[role="option"], [role="menuitem"]');
	const command = commandItem?.closest(commandSelector);
	if (command instanceof HTMLElement && commandItem instanceof HTMLElement) {
		if (!commandItem.hidden && !commandItem.classList.contains("active")) {
			activateCommandItem(command, commandItem);
		}
		return;
	}
	const option = event.target.closest('[role="option"]');
	if (
		option instanceof HTMLElement &&
		option.getAttribute("aria-selected") !== "true"
	) {
		activateListboxOption(option);
	}
}

function activateListboxOption(active) {
	const listbox = active.closest('[role="listbox"]');
	if (!(listbox instanceof HTMLElement)) return;
	for (const option of listbox.querySelectorAll(
		'[role="option"][aria-selected="true"]',
	)) {
		option.setAttribute("aria-selected", "false");
	}
	active.setAttribute("aria-selected", "true");
	const input = document.querySelector(`[aria-controls="${CSS.escape(listbox.id)}"]`);
	input?.setAttribute("aria-activedescendant", active.id);
}

function handleClick(event) {
	if (!(event.target instanceof Element)) return;
	const commandItem = event.target.closest(
		'.command [role="option"], .command [role="menuitem"]',
	);
	if (
		commandItem instanceof HTMLElement &&
		!commandItem.hasAttribute("commandfor") &&
		!commandItem.hasAttribute("data-keep-command-open")
	) {
		const dialog = commandItem.closest("dialog");
		if (dialog?.hasAttribute("popover")) dialog.togglePopover(false);
		else dialog?.close();
	}
}

function isDisabled(element) {
	return (
		element.hasAttribute("disabled") ||
		element.getAttribute("aria-disabled") === "true" ||
		element.getAttribute("data-disabled") === "true"
	);
}
