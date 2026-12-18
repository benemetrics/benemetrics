import { useOutletContext } from "react-router-dom";
import { QueryKeyPanel } from "@/components/query-key";
import type { AppOutlet } from "@/hooks/use-apps";

const windowParams: [string, string][] = [
  ["from", "ISO timestamp. Default: 6 hours before to."],
  ["to", "ISO timestamp. Default: now. A from after to is a 400."],
];

const metricParams: [string, string][] = [
  [
    "metric",
    "Required. A built-in name (duration, failure_rate, error_count, lcp, …) or any custom metric the app pushes.",
  ],
  ["dimension", "Only that dimension (say a transaction name or a label set). Default: all."],
  ...windowParams,
];

const endpoints: {
  route: string;
  summary: string;
  params: [string, string][];
  query?: string;
  response: string;
}[] = [
  {
    route: "/metrics/stats",
    summary:
      "One metric's numbers over a window of at most 7 days (a longer one is a 400). Quantiles are approximate. data is null when there are no samples.",
    params: metricParams,
    query: "?metric=duration",
    response: `{
  "data": {
    "count": 1842, "mean": 212.4,
    "p50": 180, "p75": 260, "p95": 540, "p99": 910,
    "latest": 204, "increase": 0
  }
}`,
  },
  {
    route: "/metrics/series",
    summary: "The metric in time buckets: count, mean, p50, p95 and p99 per bucket.",
    params: [
      ...metricParams,
      ["stepSeconds", "1 to 86400. Default by window: up to 6 h → 60, up to 48 h → 300, longer → 3600."],
      [
        "top",
        "1 to 100. Splits the series per dimension, for the top dimensions by count. Default: one series with dimension \"\".",
      ],
    ],
    query: "?metric=duration&stepSeconds=300",
    response: `{
  "metric": "duration",
  "unit": "millisecond",
  "points": [
    { "dimension": "", "bucketStart": "2026-12-17T10:00:00.000Z",
      "count": 41, "mean": 208.1, "p50": 176, "p95": 530, "p99": 902 }
  ]
}`,
  },
  {
    route: "/metrics/breakdown",
    summary: "One row per dimension (say per transaction), busiest first.",
    params: [...metricParams, ["limit", "1 to 100. Default: 10."]],
    query: "?metric=duration&limit=5",
    response: `{
  "data": [
    { "dimension": "GET /checkout", "count": 912, "mean": 240.2,
      "p50": 201, "p75": 288, "p95": 610, "p99": 1040 }
  ]
}`,
  },
  {
    route: "/crash-free",
    summary: "Sessions of the app's active releases (seen in the last 3 days) and how many crashed.",
    params: [],
    response: `{ "sessionCount": 5210, "crashedSessionCount": 14 }`,
  },
  {
    route: "/releases",
    summary: "The app's releases, newest first, with their sessions, crashes and issue counts.",
    params: [
      ["limit", "At most 200."],
      ["cursor", "The nextCursor of the previous page."],
    ],
    response: `{
  "data": [
    { "version": "1.4.2", "eventCount": 320, "firstSeen": "2026-12-15T09:12:00.000Z",
      "lastSeen": "2026-12-17T10:41:00.000Z", "environments": ["production"],
      "userCount": 88, "replayCount": 3, "sessionCount": 5210, "crashedSessionCount": 14,
      "issueCount": 4, "newIssueCount": 1, "regressedIssueCount": 0,
      "unresolvedIssueCount": 3, "fatalCount": 1, "trend": [] }
  ],
  "nextCursor": null
}`,
  },
  {
    route: "/releases/totals",
    summary: "How many releases are active (seen in the last 3 days) or dead, and their events.",
    params: [],
    response: `{ "active": 2, "dead": 9, "eventCount": 4180 }`,
  },
  {
    route: "/measurements",
    summary: "The metric names the app has samples of, without the derived counters. Use them as metric.",
    params: [
      ["q", "Only names starting with this."],
      ["limit", "At most 200."],
      ["cursor", "The nextCursor of the previous page."],
    ],
    response: `{ "data": ["lcp", "inp", "http_requests_total"], "nextCursor": null }`,
  },
];

export default function ApiPage() {
  const { app } = useOutletContext<AppOutlet>();
  const base = `${window.location.origin}/api/apps/${app.id}`;
  return (
    <div className="min-w-0 space-y-6">
      <title>{`${app.name} · API — benemetrics`}</title>
      <QueryKeyPanel key={app.id} appId={app.id} />
      <section aria-labelledby="auth-heading">
        <h2 id="auth-heading" className="flex items-center gap-3 font-semibold">
          <span className="font-mono text-xs text-muted-foreground">01</span> Authentication
        </h2>
        <p className="mt-3 max-w-2xl text-xs leading-relaxed text-muted-foreground">
          Send the key in the <code>Authorization</code> header with the scheme <code>ApiKey</code>.
          It reads this app only, never writes, and reaches only the routes below: any other app is
          a 404, any other route a 403, and a missing or revoked key a 401. Rotating or revoking
          takes effect at once.
        </p>
        <pre
          aria-label="Authorization header"
          className="mt-3 overflow-x-auto rounded-md border bg-code p-3 font-mono text-[11px]"
        >
          Authorization: ApiKey YOUR_API_KEY
        </pre>
      </section>
      <section aria-labelledby="reads-heading" className="border-t pt-5">
        <h2 id="reads-heading" className="flex items-center gap-3 font-semibold">
          <span className="font-mono text-xs text-muted-foreground">02</span> Reading metrics
        </h2>
        <p className="mt-3 max-w-2xl text-xs leading-relaxed text-muted-foreground">
          Every route is a GET under <code>{base}</code> and answers JSON. Timestamps are ISO 8601.
        </p>
        <div className="mt-4 space-y-6">
          {endpoints.map(({ route, summary, params, query = "", response }) => (
            <section key={route} aria-labelledby={`read-${route}`} className="min-w-0">
              <h3 id={`read-${route}`} className="font-mono text-sm">
                GET {route}
              </h3>
              <p className="mt-2 max-w-2xl text-xs leading-relaxed text-muted-foreground">
                {summary}
              </p>
              {params.length > 0 && (
                <dl className="mt-2 grid max-w-2xl grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 text-xs">
                  {params.map(([name, note]) => (
                    <div key={name} className="contents">
                      <dt className="font-mono text-primary">{name}</dt>
                      <dd className="text-muted-foreground">{note}</dd>
                    </div>
                  ))}
                </dl>
              )}
              <pre
                aria-label="Request"
                className="mt-3 overflow-x-auto rounded-md border bg-code p-3 font-mono text-[11px]"
              >{`curl "${base}${route}${query}" \\
  -H "Authorization: ApiKey YOUR_API_KEY"`}</pre>
              <pre
                aria-label="Response"
                className="mt-2 overflow-x-auto rounded-md border bg-code p-3 font-mono text-[11px]"
              >
                {response}
              </pre>
            </section>
          ))}
        </div>
      </section>
    </div>
  );
}
