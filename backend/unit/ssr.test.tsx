import { expect, test } from "bun:test";
import { renderPage } from "../../frontend/server";

test("renders the requested page with escaped public runtime configuration", async () => {
  const response = await renderPage("http://localhost/overview", {
    OIDC_ISSUER: 'https://issuer.example/"/><script>bad()</script>',
    OIDC_CLIENT_ID: "client",
    OIDC_CLIENT_SECRET: "private-secret",
  });
  const html = await response.text();
  expect(response.headers.get("content-type")).toContain("text/html");
  expect(html).toContain("Projects");
  expect(html).toContain("Loading projects");
  expect(html).toContain("OIDC_CLIENT_ID");
  expect(html).toContain("client");
  expect(html).not.toContain('<script>bad()</script>');
  expect(html).not.toContain("private-secret");
  expect(html).toContain('/assets/main.js');
});

test("server renders deep links and the login callback", async () => {
  for (const path of ["/auth/callback?code=example", "/settings/permissions", "/projects/0190f5a0-0000-7000-8000-000000000001"]) {
    const response = await renderPage(`http://localhost${path}`, {});
    expect(await response.text()).toContain('id="root"');
  }
});

test("renders the frontend self-tracking DSN as runtime configuration", async () => {
  const html = await (
    await renderPage("http://localhost/overview", { SENTRY_DSN_FRONTEND: "http://k@h/1" })
  ).text();
  expect(html).toContain('<meta data-oidc="" name="SENTRY_DSN_FRONTEND" content="http://k@h/1"/>');
});

test("renders no self-tracking tag when the DSN is unset", async () => {
  const html = await (await renderPage("http://localhost/overview", {})).text();
  expect(html).not.toContain("SENTRY_DSN_FRONTEND");
});
