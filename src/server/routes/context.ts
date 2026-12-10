import type { RuntimeController } from "#src/agent/runtime-controller.ts";
import type { DatastarClientHub } from "#src/server/datastar-client-hub.ts";
import type { HtmlPageStore } from "#src/server/html-page-store.ts";
import { RouteError } from "#src/server/route.ts";
import type { SessionImageStore } from "#src/server/session-image-store.ts";
import type { TransferredFileStore } from "#src/server/transferred-files.ts";
import type { UpdateController } from "#src/server/update-controller.ts";
import type { AppStore } from "#src/state/app-store.ts";
import type { UiRenderer } from "#src/ui/ui-renderer.ts";

export interface RouteResources {
	host: RuntimeController | undefined;
	sessionImages: SessionImageStore;
	htmlPages: HtmlPageStore;
}

export interface RouteContext {
	clientAddress?: string;
	appVersion: string;
	themeLab: boolean;
	store: AppStore;
	renderer: UiRenderer;
	notificationClients: DatastarClientHub;
	resources: RouteResources;
	transferredFiles: Pick<TransferredFileStore, "hasOwnedPath" | "importStream">;
	updates: Pick<UpdateController, "install" | "restart">;
	openWorkspace(path: string): Promise<boolean>;
	watchOpenFile?(path: string): void;
	serveStatic(request: Request): Promise<Response>;
}

export function requireHost(context: RouteContext): RuntimeController {
	if (!context.resources.host) {
		throw new RouteError(503, "Session runtime unavailable.");
	}
	return context.resources.host;
}
