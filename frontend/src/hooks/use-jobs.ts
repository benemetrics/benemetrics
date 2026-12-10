import { useCallback } from "react";
import { api } from "@/lib/api";
import { useResource } from "./use-resource";

/** A background job on its third claim or later: it keeps retrying. */
export interface FailingJob {
  id: string;
  name: string;
  payload: Record<string, unknown>;
  attempts: number;
  runAfter: string;
  lastError: string | null;
}

const PAGE_SIZE = 50;

async function jobsPage(cursor: string, signal?: AbortSignal) {
  const jobs = await api.get<FailingJob[]>(
    `/api/jobs?limit=${PAGE_SIZE}${cursor && `&cursor=${cursor}`}`,
    signal,
  );
  return { jobs, more: jobs.length === PAGE_SIZE };
}

/** The failing jobs, newest first, one page at a time: `loadMore` appends the next. */
export function useFailingJobs() {
  const resource = useResource((signal) => jobsPage("", signal), [], {
    fallbackError: "Failed to load the jobs.",
  });
  const { data, mutate } = resource;
  const loadMore = useCallback(async () => {
    const cursor = data?.more && data.jobs.at(-1)?.id;
    if (!cursor) return;
    const next = await jobsPage(cursor);
    // Appended only to the page it continues: a repeated call finds the list
    // already grown and drops its copy.
    mutate((current) =>
      current.jobs.at(-1)?.id === cursor
        ? { jobs: [...current.jobs, ...next.jobs], more: next.more }
        : current,
    );
  }, [data, mutate]);
  return { ...resource, loadMore };
}
