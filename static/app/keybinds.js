/**
 * Single delegated window keydown dispatcher for declarative `data-keybind` targets.
 * Elements with `data-on:pi-ui-keybind` receive a CustomEvent; plain controls get `.click()`.
 */

export function matchesShortcut(event, spec, darwin) {
	const primary = darwin
		? Boolean(event.metaKey) && !event.ctrlKey
		: Boolean(event.ctrlKey) && !event.metaKey;
	if (spec.primary ? !primary : Boolean(event.ctrlKey) || Boolean(event.metaKey)) {
		return false;
	}
	if (Boolean(event.altKey) !== spec.alt) return false;
	if (spec.key.kind === "code") {
		return Boolean(event.shiftKey) === spec.shift && event.code === spec.key.code;
	}
	return event.key === spec.key.key;
}

export function matchKeybind(event, config, isModalOpen = () => false) {
	for (const binding of config.bindings) {
		if (!matchesShortcut(event, binding.spec, config.darwin)) continue;
		if (binding.guardModal && isModalOpen()) return undefined;
		return binding.id;
	}
	return undefined;
}

export function bindKeybinds() {
	const dataEl = document.getElementById("pi-ui-keybinds");
	if (!dataEl?.textContent) return;
	const config = JSON.parse(dataEl.textContent);
	const isModalOpen = () =>
		Boolean(document.querySelector(":modal, dialog:popover-open"));

	window.addEventListener("keydown", (event) => {
		const id = matchKeybind(event, config, isModalOpen);
		if (!id) return;
		const targets = document.querySelectorAll(`[data-keybind~="${id}"]`);
		if (targets.length === 0) return;
		event.preventDefault();
		for (const target of targets) {
			if (!(target instanceof HTMLElement)) continue;
			if (target.hasAttribute("data-on:pi-ui-keybind")) {
				target.dispatchEvent(new CustomEvent("pi-ui-keybind", { detail: id }));
			} else {
				target.click();
			}
		}
	});
}
