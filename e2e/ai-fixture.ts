import { ADMIN_HEADERS, uploadWithSentryCli, type TestServer } from "./test-helpers";

export const RELEASE = "0123abcdef4567";
export const REPO = "https://github.com/acme/shop";
export const ANSWER = [
  "**Likely cause:** `items` can be empty.",
  "",
  "**How to fix:**",
  "```diff",
  "--- a/src/cart.ts",
  "+++ b/src/cart.ts",
  "@@ -1,3 +1,3 @@",
  " export function total(items) {",
  "-  return items.map((i) => i.price).reduce((a, b) => a + b);",
  "+  return items.map((i) => i.price).reduce((a, b) => a + b, 0);",
  " }",
  "```",
].join("\n");

const SOURCE = [
  "export function total(items) {",
  "  return items.map((i) => i.price).reduce((a, b) => a + b);",
  "}",
  "",
].join("\n");

/** An OpenAI-compatible endpoint that streams ANSWER and records each request. */
export function startAiStub() {
  const requests: { system: string; user: string }[] = [];
  const server = Bun.serve({
    port: 0,
    async fetch(request) {
      const body = (await request.json()) as { messages: { role: string; content: string }[] };
      requests.push({
        system: body.messages.find((message) => message.role === "system")?.content ?? "",
        user: body.messages.find((message) => message.role === "user")?.content ?? "",
      });
      const chunks = [ANSWER.slice(0, 40), ANSWER.slice(40)];
      const sse = [
        ...chunks.map((content) => ({ choices: [{ delta: { content } }] })),
        { choices: [{ delta: {}, finish_reason: "stop" }] },
        {
          choices: [],
          usage: { prompt_tokens: 100, completion_tokens: 20, completion_tokens_details: { reasoning_tokens: 5 } },
        },
      ]
        .map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`)
        .join("");
      return new Response(`${sse}data: [DONE]\n\n`, { headers: { "content-type": "text/event-stream" } });
    },
  });
  return { requests, url: `http://localhost:${server.port}`, stop: () => server.stop(true) };
}

const admin = (server: TestServer, method: string, path: string, body?: unknown) =>
  fetch(`${server.baseUrl}${path}`, {
    method,
    headers: ADMIN_HEADERS,
    body: body === undefined ? undefined : JSON.stringify(body),
  });

export const connectAi = (server: TestServer, stubUrl: string) =>
  admin(server, "PUT", "/api/settings/ai", { baseUrl: stubUrl, model: "stub-model" });

/**
 * Uploads a source map with sourcesContent for RELEASE through the real
 * sentry-cli, ingests an event the map resolves to src/cart.ts:2, and
 * returns the id of the issue it opened.
 */
export async function seedIssueWithSource(server: TestServer): Promise<string> {
  const { token } = (await (
    await admin(server, "POST", `/api/apps/${server.appId}/source-map-token/rotate`)
  ).json()) as { token: string };
  const upload = await uploadWithSentryCli({
    baseUrl: server.baseUrl,
    token,
    release: RELEASE,
    urlPrefix: "~/dist",
    files: {
      "app.js": "function a(){\nthrow new Error('boom')}\n//# sourceMappingURL=app.js.map\n",
      "app.js.map": JSON.stringify({
        version: 3,
        file: "app.js",
        sources: ["src/cart.ts"],
        sourcesContent: [SOURCE],
        names: [],
        mappings: "AAAA;AACA",
      }),
    },
  });
  if (upload.exitCode !== 0) throw new Error(`sentry-cli upload failed: ${upload.output}`);
  const ingested = await fetch(
    `${server.baseUrl}/api/1/store/?sentry_key=${encodeURIComponent(server.publicKey)}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        event_id: crypto.randomUUID(),
        level: "error",
        release: RELEASE,
        exception: {
          values: [
            {
              type: "TypeError",
              value: "reduce of empty array",
              stacktrace: {
                frames: [
                  { filename: "app.js", lineno: 1, colno: 1, function: "outer" },
                  { filename: "app.js", lineno: 2, colno: 1, function: "total", in_app: true },
                ],
              },
            },
          ],
        },
      }),
    },
  );
  if (!ingested.ok) throw new Error(`ingest failed: ${ingested.status}`);
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    const issues = (await (await admin(server, "GET", `/api/apps/${server.appId}/issues`)).json()) as {
      data?: { id: string }[];
    };
    if (issues.data?.[0]) return issues.data[0].id;
    await Bun.sleep(200);
  }
  throw new Error("the issue never appeared");
}
