import { expect, it } from "bun:test";
import { api } from "../api";

it("answers /livez with an empty 200, for anyone, without rendering the page", async () => {
  const response = await api.handle(new Request("http://unit/livez"));
  expect(response.status).toBe(200);
  expect(await response.text()).toBe("");
  expect(response.headers.get("content-type") ?? "").not.toContain("text/html");
});
