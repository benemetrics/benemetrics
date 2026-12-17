import { afterEach, expect, it, mock } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

GlobalRegistrator.register({ url: "http://localhost/", width: 1280, height: 800 });
let options: { props: { width: number; height: number; events: unknown[] } } | undefined;
const added: unknown[] = [];
let created = 0;
mock.module("rrweb-player", () => ({
  default: class {
    constructor(received: typeof options) {
      options = received;
      created += 1;
    }
    addEvent(event: unknown) {
      added.push(event);
    }
    $destroy() {}
  },
}));
const { cleanup, render, waitFor } = await import("@testing-library/react");
const { ReplayPlayer } = await import("@/components/session-replay");

afterEach(() => {
  cleanup();
  options = undefined;
  added.length = 0;
  created = 0;
});

const pair = [{ id: 1 }, { id: 2 }];

function playIn(width: number, height: number) {
  Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, value: width });
  window.innerHeight = height;
  return render(<ReplayPlayer events={pair} />);
}

it("fits the player to the width of its container instead of the default 1024px", async () => {
  playIn(640, 900);
  await waitFor(() => expect(options).toBeTruthy());
  expect(options!.props.width).toBe(640);
  expect(options!.props.height).toBe(360);
});

it("keeps the player inside a short window", async () => {
  playIn(640, 500);
  await waitFor(() => expect(options).toBeTruthy());
  expect(options!.props.height).toBeLessThanOrEqual(500 - 260);
});

it("waits for two events before it starts, then appends the rest as they arrive", async () => {
  const view = playIn(640, 900);
  const { rerender } = view;
  await waitFor(() => expect(options).toBeTruthy());
  expect(options!.props.events).toEqual(pair);
  rerender(<ReplayPlayer events={[...pair, { id: 3 }, { id: 4 }]} />);
  await waitFor(() => expect(added).toEqual([{ id: 3 }, { id: 4 }]));
  rerender(<ReplayPlayer events={[...pair, { id: 3 }, { id: 4 }, { id: 5 }]} />);
  await waitFor(() => expect(added).toHaveLength(3));
  expect(created).toBe(1);
});

it("does not start with fewer than two events", async () => {
  Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, value: 640 });
  render(<ReplayPlayer events={[{ id: 1 }]} />);
  await new Promise((resolve) => setTimeout(resolve, 30));
  expect(created).toBe(0);
});
