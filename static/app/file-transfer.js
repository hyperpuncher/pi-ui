import { formatBytes } from "#src/utils/format.ts";
import { validateTransferredFiles } from "#src/utils/transfer-limits.ts";
import { isString } from "#src/utils/type-guards.ts";
import {
	attachmentFileExtension,
	attachmentFileIcons,
	attachmentFileKind,
} from "#static/app/attachment-file.js";
import { closePickers } from "#static/app/pickers.js";
import { promptInput } from "#static/app/prompt.js";
import { fileUriToPath } from "#static/file-uri.js";

const FILE_REFERENCE_TYPES = [
	"text/uri-list",
	"x-special/gnome-copied-files",
	"text/plain",
];
const AVIF_JPEG_QUALITY = 0.85;
let dragDepth = 0;
let submitting = false;
const attachmentsBySession = new Map();
let currentSessionKey;

function activeSessionKey() {
	return currentSessionKey ?? "";
}

function sessionAttachments(key = activeSessionKey()) {
	return attachmentsBySession.get(key) ?? [];
}

function mutableSessionAttachments(key = activeSessionKey()) {
	let list = attachmentsBySession.get(key);
	if (!list) {
		list = [];
		attachmentsBySession.set(key, list);
	}
	return list;
}

export function syncSession(key) {
	if (currentSessionKey === undefined) {
		currentSessionKey = key;
		if (key !== "" && attachmentsBySession.has("")) {
			attachmentsBySession.set(key, attachmentsBySession.get(""));
			attachmentsBySession.delete("");
			renderAttachments();
		}
		return;
	}
	if (key === currentSessionKey) return;
	currentSessionKey = key;
	showTransferError("");
	renderAttachments();
}

export function hasFiles(data) {
	if (!data) return false;
	if (data.files?.length) return true;
	return (
		Boolean(data.types?.includes("Files")) ||
		Boolean(data.types?.includes("text/uri-list"))
	);
}

export function pick() {
	showTransferError("");
	const input = document.createElement("input");
	input.type = "file";
	input.multiple = true;
	input.addEventListener(
		"change",
		() => {
			if (input.files?.length) void insert(input.files);
		},
		{ once: true },
	);
	input.click();
}

export function enterDrag() {
	dragDepth += 1;
	return true;
}

export function leaveDrag() {
	dragDepth = Math.max(0, dragDepth - 1);
	return dragDepth > 0;
}

export function resetDrag() {
	dragDepth = 0;
}

export async function insert(data) {
	if (!data) return;
	const targetKey = activeSessionKey();
	showTransferError("");
	const transferred = transferredFiles(data);
	const needsImageHandling = transferred.some(
		(file) => isAvifImageFile(file) || isHeicImageFile(file),
	);
	const paths = extractTransferredFilePaths(data);
	if (paths.length > 0 && !needsImageHandling) {
		const unsupported = unsupportedImagePathError(paths);
		if (unsupported) {
			showTransferError(unsupported, targetKey);
			return;
		}
		addPathAttachments(paths, targetKey);
		return;
	}
	if (transferred.length === 0) return;
	const validationError = validateTransferredFiles(transferred);
	if (validationError) {
		showTransferError(validationError.message, targetKey);
		return;
	}
	let files;
	try {
		files = await prepareTransferredImages(transferred);
	} catch (error) {
		console.error(error);
		showTransferError(
			error?.message || "Could not prepare the selected images.",
			targetKey,
		);
		return;
	}
	const preparedValidationError = validateTransferredFiles(files);
	if (preparedValidationError) {
		showTransferError(preparedValidationError.message, targetKey);
		return;
	}
	const uploaded = await uploadTransferredFiles(files, targetKey);
	for (let index = 0; index < uploaded.length; index += 1) {
		const file = files[index];
		const mimeType = resolveAttachmentMimeType(file.type, uploaded[index].mimeType);
		const preview = createAttachmentPreview(file, mimeType);
		addAttachment(
			{
				path: uploaded[index].path,
				name: file.name,
				size: file.size,
				mimeType,
				staged: true,
				previewKind: preview?.kind,
				previewUrl: preview?.url,
			},
			targetKey,
		);
	}
}

export function hasAttachments() {
	return sessionAttachments().length > 0;
}

export function canSubmit(prompt) {
	return !submitting && (prompt.trim() !== "" || hasAttachments());
}

export async function submit(endpoint, prompt) {
	if (!canSubmit(prompt)) return false;
	const targetKey = activeSessionKey();
	const submittedAttachments = [...sessionAttachments(targetKey)];
	const submittedPrompt = composePrompt(
		prompt,
		submittedAttachments.map(({ path }) => path),
	);
	const imagePaths = submittedAttachments.flatMap((attachment) =>
		attachment.staged && attachment.mimeType?.startsWith("image/")
			? [attachment.path]
			: [],
	);
	submitting = true;
	try {
		const response = await fetch(endpoint, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify(
				imagePaths.length > 0
					? { prompt: submittedPrompt, imagePaths }
					: { prompt: submittedPrompt },
			),
		});
		const responseText = await response.text();
		if (!response.ok) {
			throw new Error(
				responseErrorMessage(
					responseText,
					`Prompt was not accepted (${response.status}).`,
				),
			);
		}
		removeSubmittedAttachments(targetKey, submittedAttachments);
		showTransferError("", targetKey);
		return true;
	} catch (error) {
		if (targetKey === activeSessionKey()) {
			restoreSubmittedPrompt(prompt);
			const message =
				error instanceof TypeError
					? "Could not reach the server."
					: error?.message || "Could not send the prompt.";
			showTransferError(message, targetKey);
		} else {
			window.piUi?.promptDrafts?.restore(targetKey, prompt);
		}
		return false;
	} finally {
		submitting = false;
		document
			.getElementById("prompt-box")
			?.dispatchEvent(
				new CustomEvent("pi-ui-prompt-submit-finished", { bubbles: true }),
			);
		renderAttachments();
	}
}

export function extractTransferredFilePaths(data) {
	const references =
		"getData" in data
			? FILE_REFERENCE_TYPES.flatMap((type) => data.getData(type).split(/\r?\n/))
			: [];
	for (const file of transferredFiles(data)) {
		references.push(file.path ?? "", file.webkitRelativePath ?? "");
	}
	const paths = new Set(references.map(fileReferenceToPath));
	paths.delete(undefined);
	return [...paths];
}

function transferredFiles(data) {
	if (data.files) return [...data.files];
	return Array.from(data);
}

export function isAvifImageFile(file) {
	return file.type?.toLowerCase() === "image/avif" || /\.avif$/i.test(file.name ?? "");
}

export function isHeicImageFile(file) {
	return (
		/^(?:image\/)?hei[cf]$/i.test(file.type ?? "") ||
		/\.hei[cf]$/i.test(file.name ?? "")
	);
}

export function jpegFileName(name) {
	return /\.avif$/i.test(name)
		? name.replace(/\.avif$/i, ".jpg")
		: `${name || "image"}.jpg`;
}

export function resolveAttachmentMimeType(browserMimeType, detectedMimeType) {
	if (detectedMimeType === undefined) return browserMimeType ?? "";
	if (detectedMimeType) return detectedMimeType;
	return browserMimeType?.toLowerCase().startsWith("image/")
		? ""
		: (browserMimeType ?? "");
}

function createAttachmentPreview(file, mimeType) {
	if (mimeType.startsWith("image/")) {
		const previewBlob =
			file.type === mimeType ? file : file.slice(0, file.size, mimeType);
		return { kind: "image", url: URL.createObjectURL(previewBlob) };
	}
	if (attachmentFileKind(file.name, mimeType) === "video") {
		return { kind: "video", url: URL.createObjectURL(file) };
	}
	return undefined;
}

function createPathVideoPreviewUrl(path) {
	if (attachmentFileKind(displayName(path)) !== "video") return undefined;
	const workspaceFilesEndpoint = document.body.dataset.workspaceFilesEndpoint;
	if (!workspaceFilesEndpoint) return undefined;
	return `${workspaceFilesEndpoint}/content?path=${encodeURIComponent(path)}&preview=1`;
}

function revokePreviewUrl(previewUrl) {
	if (previewUrl?.startsWith("blob:")) URL.revokeObjectURL(previewUrl);
}

function prepareTransferredImages(files) {
	return Array.fromAsync(files, (file) => {
		if (isHeicImageFile(file)) {
			throw new Error(
				"HEIC and HEIF images are not supported. Convert them to JPEG or PNG first.",
			);
		}
		return isAvifImageFile(file) ? convertAvifToJpeg(file) : file;
	});
}

export async function convertAvifToJpeg(file) {
	let bitmap;
	try {
		bitmap = await createImageBitmap(file);
		const canvas = document.createElement("canvas");
		canvas.width = bitmap.width;
		canvas.height = bitmap.height;
		const context = canvas.getContext("2d");
		if (!context) throw new Error("Canvas image conversion is unavailable.");
		context.fillStyle = "white";
		context.fillRect(0, 0, canvas.width, canvas.height);
		context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
		const blob = await new Promise((resolve, reject) => {
			canvas.toBlob(
				(result) =>
					result ? resolve(result) : reject(new Error("JPEG encoding failed.")),
				"image/jpeg",
				AVIF_JPEG_QUALITY,
			);
		});
		return new File([blob], jpegFileName(file.name), {
			type: "image/jpeg",
			lastModified: file.lastModified,
		});
	} catch (error) {
		throw new Error(`Could not convert ${file.name || "the AVIF image"} to JPEG.`, {
			cause: error,
		});
	} finally {
		bitmap?.close();
	}
}

function unsupportedImagePathError(paths) {
	if (paths.some((path) => /\.hei[cf]$/i.test(path))) {
		return "HEIC and HEIF images are not supported. Convert them to JPEG or PNG first.";
	}
	if (paths.some((path) => /\.avif$/i.test(path))) {
		return "AVIF images must be dropped, pasted, or selected with the browser file picker so they can be converted.";
	}
}

function fileReferenceToPath(value) {
	const reference = value.trim();
	if (
		!reference ||
		reference.startsWith("#") ||
		reference === "copy" ||
		reference === "cut"
	) {
		return undefined;
	}
	const uriPath = fileUriToPath(reference);
	if (uriPath) return uriPath;
	if (reference.startsWith("/") || /^[A-Za-z]:[\\/]/.test(reference)) return reference;
	return undefined;
}

function responseErrorMessage(text, fallback) {
	try {
		const parsed = JSON.parse(text);
		if (isString(parsed?.error) && parsed.error) return parsed.error;
	} catch {
		// Non-JSON response body.
	}
	return fallback;
}

async function uploadTransferredFiles(files, targetKey) {
	const endpoint = document.body.dataset.filesImportEndpoint;
	const imports = [];
	for (const file of files) {
		try {
			const response = await fetch(endpoint, {
				method: "POST",
				body: file,
				headers: {
					"x-file-name": encodeURIComponent(file.name || "pasted-file"),
				},
			});
			const responseText = await response.text();
			if (!response.ok) {
				showTransferError(
					responseErrorMessage(
						responseText,
						"Could not transfer the selected files.",
					),
					targetKey,
				);
				return imports;
			}
			const result = JSON.parse(responseText);
			if (!isString(result?.path) || !result.path) {
				showTransferError("Could not transfer the selected files.", targetKey);
				return imports;
			}
			imports.push(result);
		} catch {
			showTransferError("Could not transfer the selected files.", targetKey);
			return imports;
		}
	}
	showTransferError("", targetKey);
	return imports;
}

function showTransferError(message, targetKey = activeSessionKey()) {
	if (targetKey !== activeSessionKey()) return;
	const input = promptInput();
	if (!input) return;
	let error = document.getElementById("file-transfer-error");
	if (!(error instanceof HTMLParagraphElement)) {
		error = document.createElement("p");
		error.id = "file-transfer-error";
		error.className = "file-transfer-error";
		error.setAttribute("role", "alert");
		error.setAttribute("aria-live", "polite");
		(input.closest(".prompt-surface") ?? input).before(error);
	}
	error.textContent = message;
	error.hidden = !message;
}

export function formatFileReferences(paths) {
	return `${paths.join("\n")}\n`;
}

export function composePrompt(prompt, paths) {
	if (paths.length === 0) return prompt;
	const references = formatFileReferences(paths);
	return prompt.trim() ? `${references}${prompt}` : references.trimEnd();
}

function addPathAttachments(paths, targetKey) {
	for (const path of paths) {
		const previewUrl = createPathVideoPreviewUrl(path);
		addAttachment(
			previewUrl ? { path, previewKind: "video", previewUrl } : { path },
			targetKey,
		);
	}
}

function addAttachment(attachment, targetKey) {
	const attachments = mutableSessionAttachments(targetKey);
	if (
		!attachment.path ||
		attachments.some((existing) => existing.path === attachment.path)
	) {
		revokePreviewUrl(attachment.previewUrl);
		return;
	}
	attachments.push(attachment);
	if (targetKey !== activeSessionKey()) return;
	renderAttachments();
	promptInput()?.focus();
	closePickers(true);
}

function restoreSubmittedPrompt(prompt) {
	const input = promptInput();
	if (!input || input.value !== "" || !prompt) return;
	input.value = prompt;
	input.dispatchEvent(new Event("input", { bubbles: true }));
}

function removeSubmittedAttachments(targetKey, submitted) {
	const attachments = attachmentsBySession.get(targetKey);
	if (!attachments) return;
	for (const attachment of submitted) {
		const index = attachments.indexOf(attachment);
		if (index < 0) continue;
		attachments.splice(index, 1);
		revokePreviewUrl(attachment.previewUrl);
	}
	if (attachments.length === 0) attachmentsBySession.delete(targetKey);
}

function removeAttachment(path, targetKey) {
	const attachments = attachmentsBySession.get(targetKey);
	if (!attachments) return;
	const index = attachments.findIndex((attachment) => attachment.path === path);
	if (index < 0) return;
	const [attachment] = attachments.splice(index, 1);
	revokePreviewUrl(attachment.previewUrl);
	if (attachments.length === 0) attachmentsBySession.delete(targetKey);
	if (targetKey === activeSessionKey()) {
		renderAttachments();
		promptInput()?.focus({ preventScroll: true });
	}
}

function renderAttachments() {
	const tray = document.getElementById("prompt-attachments");
	if (!(tray instanceof HTMLElement)) return;
	const targetKey = activeSessionKey();
	const attachments = sessionAttachments(targetKey);
	tray.replaceChildren(
		...attachments.map((attachment) => renderAttachment(attachment, targetKey)),
	);
	tray.hidden = attachments.length === 0;
	const send = document.querySelector("[data-send-trigger]");
	if (send instanceof HTMLButtonElement)
		send.disabled = !canSubmit(promptInput()?.value ?? "");
}

function renderAttachment(attachment, targetKey) {
	const name = attachment.name || displayName(attachment.path);
	const item = document.createElement("button");
	item.type = "button";
	const previewKind = attachment.previewUrl ? attachment.previewKind : undefined;
	item.className = `prompt-attachment prompt-attachment-${previewKind ?? "file"}`;
	item.setAttribute("aria-label", `Remove ${name}`);
	item.addEventListener("mousedown", (event) => event.preventDefault());
	item.addEventListener("click", () => removeAttachment(attachment.path, targetKey));
	if (previewKind === "image") {
		const preview = document.createElement("span");
		preview.className = "prompt-attachment-preview";
		const image = document.createElement("img");
		image.className = "prompt-attachment-image-content";
		image.src = attachment.previewUrl;
		image.alt = "";
		preview.append(image);
		item.append(preview, removeBadge());
		return item;
	}
	if (previewKind === "video") {
		const preview = document.createElement("span");
		preview.className = "prompt-attachment-preview";
		const video = document.createElement("video");
		video.className = "prompt-attachment-video-content";
		video.src = `${attachment.previewUrl}#t=0.1`;
		video.muted = true;
		video.playsInline = true;
		video.preload = "metadata";
		video.setAttribute("aria-hidden", "true");
		video.addEventListener(
			"error",
			() => {
				revokePreviewUrl(attachment.previewUrl);
				attachment.previewUrl = undefined;
				attachment.previewKind = undefined;
				if (targetKey === activeSessionKey()) renderAttachments();
			},
			{ once: true },
		);
		preview.append(video, videoPlayBadge());
		item.append(preview, removeBadge());
		return item;
	}

	const extension = attachmentFileExtension(name);
	const kind = attachmentFileKind(name, attachment.mimeType);
	const icon = document.createElement("span");
	icon.className = "prompt-attachment-file-icon";
	icon.dataset.fileKind = kind;
	icon.append(attachmentFileIcon(kind));
	if (extension) {
		const extensionElement = document.createElement("span");
		extensionElement.className = "prompt-attachment-extension";
		extensionElement.textContent = extension;
		icon.append(extensionElement);
	}
	item.append(icon);
	const details = document.createElement("span");
	details.className = "prompt-attachment-details";
	const nameElement = document.createElement("span");
	nameElement.className = "prompt-attachment-name";
	nameElement.textContent = name;
	details.append(nameElement);
	const meta = document.createElement("span");
	meta.className = "prompt-attachment-meta";
	meta.textContent =
		attachment.size !== undefined ? formatBytes(attachment.size) : "local file";
	details.append(meta);
	item.append(details, removeBadge());
	return item;
}

function videoPlayBadge() {
	const badge = document.createElement("span");
	badge.className = "prompt-attachment-video-badge";
	badge.setAttribute("aria-hidden", "true");
	const namespace = "http://www.w3.org/2000/svg";
	const svg = document.createElementNS(namespace, "svg");
	svg.setAttribute("class", "prompt-attachment-video-play-icon");
	svg.setAttribute("viewBox", "0 0 24 24");
	svg.setAttribute("fill", "currentColor");
	svg.setAttribute("aria-hidden", "true");
	const polygon = document.createElementNS(namespace, "polygon");
	polygon.setAttribute("points", "6 4 20 12 6 20 6 4");
	svg.append(polygon);
	badge.append(svg);
	return badge;
}

function removeBadge() {
	const badge = document.createElement("span");
	badge.className = "prompt-attachment-remove";
	badge.textContent = "×";
	badge.setAttribute("aria-hidden", "true");
	return badge;
}

function displayName(path) {
	return path.split(/[\\/]/).filter(Boolean).at(-1) || path;
}

function attachmentFileIcon(kind) {
	const namespace = "http://www.w3.org/2000/svg";
	const icon = attachmentFileIcons[kind] ?? attachmentFileIcons.file;
	const svg = document.createElementNS(namespace, "svg");
	svg.setAttribute("class", "prompt-attachment-file-type-icon");
	svg.setAttribute("viewBox", "0 0 24 24");
	svg.setAttribute("fill", "none");
	svg.setAttribute("stroke", "currentColor");
	svg.setAttribute("stroke-linecap", "round");
	svg.setAttribute("stroke-linejoin", "round");
	svg.setAttribute("stroke-width", "2");
	svg.setAttribute("aria-hidden", "true");
	for (const data of icon.paths) {
		const path = document.createElementNS(namespace, "path");
		path.setAttribute("d", data);
		svg.append(path);
	}
	if (icon.circle) {
		const circle = document.createElementNS(namespace, "circle");
		for (const [name, value] of Object.entries(icon.circle)) {
			circle.setAttribute(name, String(value));
		}
		svg.append(circle);
	}
	return svg;
}
