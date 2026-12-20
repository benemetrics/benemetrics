import { natsStream } from "../nats";
import { TOPICS } from "../topics";

export function suggestionStream(appId: string, issueId: string, job: { id: string; attempts: number }) {
  let sent = 0;
  let buffer = "";
  let timer: Timer | undefined;
  const flush = () => {
    clearTimeout(timer);
    timer = undefined;
    if (!buffer) return;
    const line = { receivedAt: new Date().toISOString(), generationId: job.id, attempt: job.attempts, offset: sent, text: buffer };
    sent += buffer.length;
    buffer = "";
    void natsStream
      .publish(`${TOPICS.LIVE}.suggestions.${appId}.${issueId}`, `${JSON.stringify(line)}\n`)
      .catch(() => {});
  };
  return {
    push(text: string) {
      buffer += text;
      timer ??= setTimeout(flush, 100);
    },
    flush,
  };
}
