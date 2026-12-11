import { api, ApiError } from "@/lib/api";
import { currentUser } from "@/lib/oidc";
import type { LogConfig, Platform, ScrapeConfig } from "shared/apps";
import type { ProjectRecord } from "./use-projects";
import type { CrashFree } from "./use-releases";
import { NotFoundError, useResource } from "./use-resource";

export interface AppRecord {
  id: string;
  projectId: string;
  name: string;
  platform: Platform;
  publicKey: string;
  updatedAt: string;
}

export interface AppService {
  logConfig: LogConfig | null;
  scrapeConfig: ScrapeConfig | null;
}

export interface AppDetail extends AppRecord, AppService {}

export interface AppOutlet {
  app: AppDetail;
  updateApp: (patch: Partial<AppDetail>) => void;
  canWrite: boolean;
  crashFree: CrashFree | null;
}

export interface SourceMapTokenRecord {
  tokenPrefix: string;
  lastUsedAt: string | null;
}

export function useAppDetail(projectId: string | undefined, appId: string | undefined) {
  return useResource(
    async (signal) => {
      const [project, app, sourceMapToken] = await Promise.all([
        api.get<ProjectRecord>(`/api/projects/${projectId}`, signal),
        api.get<AppDetail>(`/api/apps/${appId}`, signal),
        currentUser().isAdmin
          ? api
              .get<SourceMapTokenRecord>(`/api/apps/${appId}/source-map-token`, signal)
              .catch((cause: unknown) => {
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
