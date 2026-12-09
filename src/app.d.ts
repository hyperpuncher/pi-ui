interface TransferFileCollection {
	readonly length: number;
}

interface FileTransferData {
	readonly files?: TransferFileCollection;
	readonly types?: readonly string[];
}

interface PiUiNamespace {
	controls: {
		refresh(root?: Document | Element, options?: { resetScroll?: boolean }): void;
		activate(command: HTMLElement, active: HTMLElement): void;
	};
	codeTheme: {
		loadFontPreviews(light: string, dark: string): void;
		loadPreviews(): void;
	};
	dateTime: {
		hydrate(element: HTMLTimeElement): void;
	};
	fonts: {
		apply(mono: string, sans: string): void;
	};
	fileTransfer: {
		pick(): void;
		hasFiles(data?: FileTransferData): boolean;
		insert(data?: FileTransferData | TransferFileCollection): Promise<void>;
		hasAttachments(): boolean;
		canSubmit(prompt: string): boolean;
		syncSession(key: string): void;
		submit(endpoint: string, prompt: string): Promise<boolean>;
		enterDrag(): boolean;
		leaveDrag(): boolean;
		resetDrag(): void;
	};
	hydratePierreDiff(element: HTMLElement): void;
	messageScroll: {
		holdPosition(): void;
		restorePosition(): void;
		bindResize(): void;
		enterSession(key: string, restored: boolean): void;
		leaveSession(key: string): void;
		scrollBottom(): void;
		scrollPreviousUser(): void;
	};
	pickers: {
		close(): void;
		complete(name: string): void;
		isFileOpen(): boolean;
		isOpen(): boolean;
		sync(reset?: boolean): void;
	};
	prompt: {
		autofocus(): void;
		clear(): void;
		setValue(value: string): void;
		syncMentions(sessionKey?: string): void;
	};
	promptHistory: {
		handleInput(): void;
		handleKeydown(event: KeyboardEvent, entries: readonly string[]): boolean;
	};
	promptDrafts: {
		sync(key: string, text: string): string | null;
		restore(key: string, text: string): void;
	};
	windowFocus: {
		restore(): void;
		suspend(): void;
	};
	workspaceReview: {
		applyOpen(open: boolean): void;
		clearSelection(): void;
		focusEditor(): void;
		focusFiles(): void;
		focusGit(): void;
	};
	shouldAbortOnEscape(event: KeyboardEvent): boolean;
}

interface Window {
	piUi: PiUiNamespace;
	piUiTheme: {
		currentMode(): "light" | "dark";
		currentPreference(): "light" | "dark" | "system";
		setMode(preference: "light" | "dark" | "system"): void;
	};
}

declare namespace JSX {
	interface HtmlTag {
		autofocus?: boolean;
	}

	interface HtmlVideoTag {
		playsinline?: boolean;
		preload?: "none" | "metadata" | "auto" | "";
	}

	interface IntrinsicElements {
		"datastar-inspector": Record<string, never>;
	}
}
