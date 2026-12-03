window.piUiTheme = (() => {
	const root = document.documentElement;
	const colorSchemeMeta = document.querySelector('meta[name="color-scheme"]');
	const themeColorMeta = document.querySelector('meta[name="theme-color"]');
	const darkQuery = matchMedia("(prefers-color-scheme: dark)");
	const reducedMotionQuery = matchMedia("(prefers-reduced-motion: reduce)");
	let activeTransition = null;

	function currentPreference() {
		const scheme = colorSchemeMeta?.content;
		return scheme === "light" || scheme === "dark" ? scheme : "system";
	}

	function resolveMode(preference) {
		if (preference === "dark" || preference === "light") return preference;
		return darkQuery.matches ? "dark" : "light";
	}

	function currentMode() {
		return root.dataset.colorScheme === "dark" ? "dark" : "light";
	}

	function commitMode(preference, mode) {
		if (colorSchemeMeta) {
			colorSchemeMeta.content = preference === "system" ? "light dark" : preference;
		}
		root.dataset.colorScheme = mode;
		// Match --surface-canvas in tokens.css (light: --gray-1, dark: black).
		if (themeColorMeta) {
			themeColorMeta.content = mode === "dark" ? "black" : "oklch(95% 0 none)";
		}
		window.dispatchEvent(new Event("pi-ui-theme-mode-changed"));
	}

	function transitionTo(preference) {
		const nextMode = resolveMode(preference);
		if (currentMode() === nextMode || reducedMotionQuery.matches) {
			commitMode(preference, nextMode);
			return;
		}
		root.dataset.themeTransition = "";
		const transition = document.startViewTransition(() => {
			commitMode(preference, nextMode);
		});
		activeTransition = transition;
		const cleanup = () => {
			if (activeTransition === transition) {
				activeTransition = null;
				delete root.dataset.themeTransition;
			}
		};
		transition.finished.then(cleanup, cleanup);
	}

	function setMode(preference) {
		if (currentPreference() === preference) return;
		transitionTo(preference);
	}

	const initialPreference = currentPreference();
	commitMode(initialPreference, resolveMode(initialPreference));
	darkQuery.addEventListener("change", () => {
		if (currentPreference() === "system") transitionTo("system");
	});

	return {
		currentMode,
		currentPreference,
		setMode,
	};
})();
