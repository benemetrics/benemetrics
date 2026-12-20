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
        max_tokens: 400,
        messages: [
          { role: "system", content: system },
          { role: "user", content: user },
        ],
      }),
      signal: AbortSignal.timeout(60_000),
    },
  ).catch((cause: unknown) => {
    throw new AiError(
      `The AI endpoint could not be reached: ${cause instanceof Error ? cause.message : String(cause)}`,
    );
  });
  if (!response.ok)
    throw new AiError(`The AI endpoint answered ${response.status}`);
  const body = (await response.json().catch(() => null)) as {
    choices?: { message?: { content?: unknown } }[];
  } | null;
  const content = body?.choices?.[0]?.message?.content;
  if (typeof content !== "string" || content.trim() === "")
    throw new AiError("The AI endpoint answered without a message");
  return content.trim();
}
