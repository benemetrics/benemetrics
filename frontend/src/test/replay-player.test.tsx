import { afterEach, expect, it, mock } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

GlobalRegistrator.register({ url: "http://localhost/", width: 1280, height: 800 });
let options: { props: { width: number; height: number } } | undefined;
mock.module("rrweb-player", () => ({
  default: class {
    constructor(received: typeof options) {
      options = received;
    }
    $destroy() {}
  },
}));
const { cleanup, render, waitFor } = await import("@testing-library/react");
const { ReplayPlayer } = await import("@/components/session-replay");

afterEach(() => {
  cleanup();
  options = undefined;
});

function playIn(width: number, height: number) {
  Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, value: width });
  window.innerHeight = height;
  render(<ReplayPlayer events={[]} />);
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
