import { ApiError } from "@/lib/api";
import { abortable, call, client, type Data } from "@/lib/client";
import { currentUser } from "@/lib/oidc";
import type { CrashFree } from "./use-releases";
import { NotFoundError, useResource } from "./use-resource";

export type AppDetail = Data<ReturnType<typeof client.api.apps>["get"]>;

export type AppRecord = Omit<AppDetail, "logConfig" | "scrapeConfig">;

export interface AppOutlet {
  app: AppDetail;
  updateApp: (patch: Partial<AppDetail>) => void;
  canWrite: boolean;
  crashFree: CrashFree | null;
}

export type SourceMapTokenRecord = Data<
  ReturnType<typeof client.api.apps>["source-map-token"]["get"]
>;

export function useAppDetail(projectId: string | undefined, appId: string | undefined) {
  return useResource(
    async (signal) => {
      const [project, app, sourceMapToken] = await Promise.all([
        call(client.api.projects({ projectId: projectId! }).get(abortable(signal))),
        call(client.api.apps({ appId: appId! }).get(abortable(signal))),
        currentUser().isAdmin
          ? call(
              client.api.apps({ appId: appId! })["source-map-token"].get(abortable(signal)),
            ).catch((cause: unknown) => {
              if (!(cause instanceof ApiError) || cause.status !== 404) throw cause;
              return null;
            })
          : null,
      ]);
      if (app.projectId !== projectId) throw new NotFoundError();
      return { project, app, sourceMapToken };
    },
    [projectId, appId],
    { enabled: !!projectId && !!appId, fallbackError: "Failed to load the app." },
  );
}
