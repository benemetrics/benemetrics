import { toast } from "sonner";
import { Btn } from "@/components/ui-kit";
import { useFailingJobs } from "@/hooks/use-jobs";

/**
 * The background jobs that keep failing: deletes, purges and copies that
 * retry on their own (every 5 minutes at most) until they succeed. Read-only:
 * the list shows what is stuck and why, so the cause can be fixed.
 */
export default function SettingsJobsPage() {
  const {
    data, loading, error, reload,
    loadMore,
  } = useFailingJobs();

  if (loading && !data) {
    return <div className="panel p-6 text-sm text-muted-foreground">Loading jobs…</div>;
  }
  if (error) {
    return (
      <div role="alert" className="panel space-y-3 p-4 text-sm text-destructive">
        <p>{error}</p>
        <Btn onClick={reload}>Retry</Btn>
      </div>
    );
  }
  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">
        Background jobs on their third attempt or later. They retry on their own until they
        succeed; the last error says what to fix.
      </p>
      {data?.jobs.length === 0 && (
        <p className="panel p-8 text-center font-mono text-sm text-muted-foreground">
          No failing jobs.
        </p>
      )}
      {data?.jobs.map((job) => (
        <article key={job.id} className="panel border-l-2 border-destructive p-4">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-xs">
            <span className="font-bold">{job.name}</span>
            <span>attempts: {job.attempts}</span>
            <span className="text-muted-foreground">
              next: {new Date(job.runAfter).toLocaleString()}
            </span>
          </div>
          <pre className="mt-2 overflow-x-auto font-mono text-xs text-muted-foreground">
            {JSON.stringify(job.payload)}
          </pre>
          <p className="mt-2 break-words font-mono text-xs text-destructive">
            {job.lastError ?? "no error recorded (its worker stopped)"}
          </p>
        </article>
      ))}
      {data?.more && (
        <div className="flex justify-center">
          <Btn onClick={() => void loadMore().catch(() => toast.error("Failed to load more jobs."))}>
            Load more jobs
          </Btn>
        </div>
      )}
    </div>
  );
}
