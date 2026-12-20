import { describe, expect, it, spyOn } from "bun:test";
import { natsStream } from "../nats";
import { suggestionStream } from "../domain/suggestion-stream";

const appId = "0190f5a0-0000-7000-8000-0000000000a1";
const issueId = "0190f5a0-0000-7000-8000-0000000000e1";
const job = { id: "job-1", attempts: 2 };
const publishes = () => spyOn(natsStream, "publish").mockResolvedValue(undefined as never);
const sent = (publish: ReturnType<typeof publishes>) =>
  publish.mock.calls.map(([subject, data]) => ({ subject, line: JSON.parse(String(data)) }));

describe("suggestionStream", () => {
  it("batches pushes into one line per 100 ms, numbering each by its character offset", async () => {
    const publish = publishes();
    const stream = suggestionStream(appId, issueId, job);
    stream.push("a");
    stream.push("bc");
    expect(publish).not.toHaveBeenCalled();
    await Bun.sleep(130);
    stream.push("d");
    await Bun.sleep(130);
    const lines = sent(publish);
    expect(lines.map(({ subject }) => subject)).toEqual([
      `benemetrics.live.suggestions.${appId}.${issueId}`,
      `benemetrics.live.suggestions.${appId}.${issueId}`,
    ]);
    expect(lines.map(({ line }) => [line.offset, line.text])).toEqual([[0, "abc"], [3, "d"]]);
    expect(lines[0]!.line).toMatchObject({ generationId: "job-1", attempt: 2 });
    expect(Number.isNaN(Date.parse(lines[0]!.line.receivedAt))).toBe(false);
    expect(String(publish.mock.calls[0]![1]).endsWith("\n")).toBe(true);
  });

  it("flush publishes what is buffered at once, and nothing when empty", () => {
    const publish = publishes();
    const stream = suggestionStream(appId, issueId, job);
    stream.flush();
    expect(publish).not.toHaveBeenCalled();
    stream.push("tail");
    stream.flush();
    stream.flush();
    expect(sent(publish).map(({ line }) => line.text)).toEqual(["tail"]);
  });

  it("drops a failed publish without throwing", async () => {
    spyOn(natsStream, "publish").mockRejectedValue(new Error("nats down"));
    const stream = suggestionStream(appId, issueId, job);
    stream.push("x");
    stream.flush();
    await Bun.sleep(10);
  });
});
