import { useCallback } from "react";
import { abortable, call, client, type Data } from "@/lib/client";
import { useResource } from "./use-resource";

/** A background job on its third claim or later: it keeps retrying. */
type FailingJob = Data<typeof client.api.jobs.get>[number];

const PAGE_SIZE = 50;

async function jobsPage(cursor: string, signal?: AbortSignal) {
  const jobs = await call(
    client.api.jobs.get({
      query: { limit: String(PAGE_SIZE), ...(cursor && { cursor }) },
      ...abortable(signal),
    }),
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
