export class AiError extends Error {}

export async function complete(
  connection: { baseUrl: string; model: string; apiKey: string | null },
  system: string,
  user: string,
  onDelta?: (text: string) => void,
): Promise<string> {
  const controller = new AbortController();
  let timer: Timer;
  const arm = () => {
    clearTimeout(timer);
    timer = setTimeout(() => controller.abort(), onDelta ? 60_000 : 150_000);
  };
  arm();
  try {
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
          ...(onDelta && { stream: true }),
          messages: [
            { role: "system", content: system },
            { role: "user", content: user },
          ],
        }),
        signal: controller.signal,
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
    let content: unknown;
    let finish: unknown;
    if (onDelta && response.body && response.headers.get("content-type")?.includes("text/event-stream")) {
      let answer = "";
      const handle = (line: string) => {
        const payload = line.startsWith("data:") ? line.slice(5).trim() : "";
        if (!payload || payload === "[DONE]") return;
        let chunk: { error?: { message?: unknown }; choices?: { delta?: { content?: unknown }; finish_reason?: unknown }[] };
        try {
          chunk = JSON.parse(payload);
        } catch {
          return;
        }
        if (chunk.error)
          throw new AiError(`The AI endpoint failed: ${String(chunk.error.message ?? chunk.error).slice(0, 200)}`);
        const choice = chunk.choices?.[0];
        if (typeof choice?.delta?.content === "string" && choice.delta.content) {
          answer += choice.delta.content;
          onDelta(choice.delta.content);
        }
        if (choice?.finish_reason) finish = choice.finish_reason;
      };
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let pending = "";
      for (;;) {
        const read = await reader.read().catch((cause: unknown) => {
          throw new AiError(
            `The AI endpoint stopped answering: ${cause instanceof Error ? cause.message : String(cause)}`,
          );
        });
        if (read.done) break;
        arm();
        const lines = (pending + decoder.decode(read.value, { stream: true })).split("\n");
        pending = lines.pop()!;
        lines.forEach(handle);
      }
      handle(pending);
      content = answer;
    } else {
      const body = (await response.json().catch(() => null)) as {
        choices?: { finish_reason?: unknown; message?: { content?: unknown } }[];
      } | null;
      content = body?.choices?.[0]?.message?.content;
      finish = body?.choices?.[0]?.finish_reason;
      if (onDelta && typeof content === "string" && content.trim() !== "") onDelta(content);
    }
    if (typeof content !== "string" || content.trim() === "")
      throw new AiError(
        finish === "length"
          ? "The AI endpoint ran out of tokens before answering"
          : "The AI endpoint answered without a message",
      );
    return content.trim();
  } finally {
    clearTimeout(timer!);
  }
}
