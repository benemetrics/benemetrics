import { useCallback, useEffect, useState } from "react";
import { api } from "@/lib/api";
import { fetchAllPages } from "@/lib/pagination";

const PAGE_SIZE = 100;

export interface PermissionRuleRecord {
  id: string;
  name: string;
  group: string;
  projectIds: string[];
  isEnabled: boolean;
  canWrite: boolean;
  updatedAt: string;
}

export interface PermissionGrantRecord {
  id: string;
  identityId: string;
  label: string | null;
  projectIds: string[];
  isEnabled: boolean;
  canWrite: boolean;
  updatedAt: string;
}

export interface ProjectOption {
  id: string;
  name: string;
}

export function usePermissions() {
  const [projects, setProjects] = useState<ProjectOption[]>([]);
  const [rules, setRules] = useState<PermissionRuleRecord[]>([]);
  const [grants, setGrants] = useState<PermissionGrantRecord[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [reloadKey, setReloadKey] = useState(0);

  const reload = useCallback(() => setReloadKey((key) => key + 1), []);

  useEffect(() => {
    const controller = new AbortController();
    let alive = true;
    setLoading(true);
    setError(null);
    void Promise.all([
      fetchAllPages<ProjectOption>("/api/projects", controller.signal, (row) => row.id),
      api.get<PermissionRuleRecord[]>(
        `/api/permissions/rules?limit=${PAGE_SIZE}`,
        controller.signal,
      ),
      api.get<PermissionGrantRecord[]>(
        `/api/permissions/grants?limit=${PAGE_SIZE}`,
        controller.signal,
      ),
    ])
      .then(([projectRows, ruleRows, grantRows]) => {
        if (!alive) return;
        setProjects(projectRows);
        setRules(ruleRows);
        setGrants(grantRows);
      })
      .catch((cause: unknown) => {
        if (!alive || controller.signal.aborted) return;
        setError(cause instanceof Error ? cause.message : "Failed to load permissions.");
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
      controller.abort();
    };
  }, [reloadKey]);

  return { projects, rules, grants, error, loading, reload };
}

export type TtlUnit = "day" | "week" | "month" | "year";

export interface EventsTtl {
  amount: number;
  unit: TtlUnit;
}

interface EventsTtlResponse {
  events: {
    table: string;
    expression: string;
    interval: EventsTtl | null;
  };
}

export interface SaveTtlResult {
  events: EventsTtlResponse["events"];
  s3Error?: string;
}

export function useEventsRetention() {
  const [ttl, setTtl] = useState<EventsTtl | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [s3Error, setS3Error] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  const reload = useCallback(() => setReloadKey((key) => key + 1), []);

  useEffect(() => {
    const controller = new AbortController();
    let alive = true;
    setLoading(true);
    setError(null);
    setS3Error(null);
    void api
      .get<EventsTtlResponse>("/api/settings/events-ttl", controller.signal)
      .then((response) => {
        if (!alive) return;
        setTtl(response.events.interval);
      })
      .catch((cause: unknown) => {
        if (!alive || controller.signal.aborted) return;
        setError(cause instanceof Error ? cause.message : "Failed to load event TTL.");
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
      controller.abort();
    };
  }, [reloadKey]);

  const save = useCallback(async (next: EventsTtl): Promise<SaveTtlResult> => {
    const result = await api.put<SaveTtlResult>("/api/settings/events-ttl", next);
    setTtl(result.events.interval);
    setS3Error(result.s3Error ?? null);
    return result;
  }, []);

  return { ttl, loading, error, s3Error, save, reload };
}
