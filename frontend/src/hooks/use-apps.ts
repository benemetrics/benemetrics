import { api, ApiError } from "@/lib/api";
import type { LogConfig, Platform, ScrapeConfig } from "shared/apps";
import type { ProjectRecord } from "./use-projects";
import { NotFoundError, useResource } from "./use-resource";

export interface AppRecord {
  id: string;
  projectId: string;
  name: string;
  platform: Platform;
  publicKey: string;
  updatedAt: string;
}

export interface AppDetail extends AppRecord {
  service: AppService | null;
}

export interface AppService {
  logConfig: LogConfig | null;
  scrapeConfig: ScrapeConfig | null;
}

export interface AppOutlet {
  app: AppDetail;
  reload: () => void;
  canWrite: boolean;
}

export interface SourceMapTokenRecord {
  id: string;
  appId: string;
  tokenPrefix: string;
  lastUsedAt: string | null;
}

export function useAppDetail(projectId: string | undefined, appId: string | undefined) {
  return useResource(
    async (signal) => {
      let tokenError: string | null = null;
      const [project, app, sourceMapToken] = await Promise.all([
        api.get<ProjectRecord>(`/api/projects/${projectId}`, signal),
        api.get<AppDetail>(`/api/apps/${appId}`, signal),
        api
          .get<SourceMapTokenRecord>(`/api/apps/${appId}/source-map-token`, signal)
          .catch((cause: unknown) => {
            if (!(cause instanceof ApiError) || ![403, 404].includes(cause.status)) throw cause;
            if (cause.status === 403)
              tokenError = "Admin access required to manage source-map tokens.";
            return null;
          }),
      ]);
      if (app.projectId !== projectId) throw new NotFoundError();
      return { project, app, sourceMapToken, tokenError };
    },
    [projectId, appId],
    { enabled: !!projectId && !!appId, fallbackError: "Failed to load the app." },
  );
}
