export class AiError extends Error {}

export async function complete(
  connection: { baseUrl: string; model: string; apiKey: string | null },
  system: string,
  user: string,
): Promise<string> {
  const response = await fetch(
    `${connection.baseUrl.replace(/\/+$/, "")}/chat/completions`,
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(connection.apiKey && {
          authorization: `Bearer ${connection.apiKey}`,
        }),
      },
      body: JSON.stringify({
        model: connection.model,
        max_tokens: 8000,
        messages: [
          { role: "system", content: system },
          { role: "user", content: user },
        ],
      }),
      signal: AbortSignal.timeout(150_000),
    },
  ).catch((cause: unknown) => {
    throw new AiError(
      `The AI endpoint could not be reached: ${cause instanceof Error ? cause.message : String(cause)}`,
    );
  });
  if (!response.ok) {
    const text = await response.text().catch(() => "");
    let reason = text;
    try {
      reason = JSON.parse(text).error?.message ?? text;
    } catch {}
    throw new AiError(
      `The AI endpoint answered ${response.status}${reason ? `: ${String(reason).slice(0, 200)}` : ""}`,
    );
  }
  const body = (await response.json().catch(() => null)) as {
    choices?: { finish_reason?: unknown; message?: { content?: unknown } }[];
  } | null;
  const content = body?.choices?.[0]?.message?.content;
  if (typeof content !== "string" || content.trim() === "")
    throw new AiError(
      body?.choices?.[0]?.finish_reason === "length"
        ? "The AI endpoint ran out of tokens before answering"
        : "The AI endpoint answered without a message",
    );
  return content.trim();
}
