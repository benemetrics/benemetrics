/**
 * Shared WebView helpers for the route-scoped SPA tests. Test-only: the
 * helpers drive the real DOM; nothing here is imported by production code.
 */

export async function bodyText(view: Bun.WebView): Promise<string> {
  try {
    return (await view.evaluate("document.body.innerText")) ?? "";
  } catch {
    // The page is mid-navigation (e.g. an OIDC round-trip reloads it).
    return "";
  }
}

/** Polls the rendered text until it contains `text` (case-insensitive). */
export async function waitForTextInUI(
  view: Bun.WebView,
  text: string,
  timeoutMs = 20000,
  screenshotPath = "/tmp/e2e-ui-failure.png",
): Promise<string> {
  const start = Date.now();
  let body = "";
  while (Date.now() - start < timeoutMs) {
    body = await bodyText(view);
    if (body.toLowerCase().includes(text.toLowerCase())) return body;
    await Bun.sleep(400);
  }
  const shot = await view.screenshot();
  await Bun.write(screenshotPath, shot);
  const location = await view.evaluate("window.location.href");
  throw new Error(
    `"${text}" not found in the UI within ${timeoutMs}ms at ${location}. Page text: ${body.slice(0, 300)}`,
  );
}

/** Clicks the first button/action whose trimmed text equals `text`. */
export async function clickText(
  view: Bun.WebView,
  text: string,
  timeoutMs = 15000,
): Promise<boolean> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const clicked =
      (await view.evaluate(`(() => {
        const target = Array.from(
          document.querySelectorAll("button, .action, [role=button]"),
        ).find((el) => (el.innerText || "").trim() === ${JSON.stringify(text)});
        if (!target) return false;
        target.click();
        return true;
      })()`)) ?? false;
    if (clicked) return true;
    await Bun.sleep(300);
  }
  return false;
}

/** Clicks the first element matching a CSS selector. */
export async function clickSelector(
  view: Bun.WebView,
  selector: string,
  timeoutMs = 15000,
): Promise<boolean> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const clicked =
      (await view.evaluate(`(() => {
        const el = document.querySelector(${JSON.stringify(selector)});
        if (!el) return false;
        el.click();
        return true;
      })()`)) ?? false;
    if (clicked) return true;
    await Bun.sleep(300);
  }
  return false;
}

/** Sets a React-controlled input identified by its placeholder. */
export async function fillPlaceholder(
  view: Bun.WebView,
  placeholder: string,
  value: string,
  timeoutMs = 15000,
): Promise<boolean> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const filled =
      (await view.evaluate(`(() => {
      const input = Array.from(document.querySelectorAll("input, textarea"))
        .find((el) => el.placeholder === ${JSON.stringify(placeholder)});
      if (!input) return false;
      const proto = input.tagName === "TEXTAREA"
        ? window.HTMLTextAreaElement.prototype
        : window.HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, "value").set;
      setter.call(input, ${JSON.stringify(value)});
      input.dispatchEvent(new Event("input", { bubbles: true }));
      return true;
    })()`)) ?? false;
    if (filled) return true;
    await Bun.sleep(200);
  }
  return false;
}

/** Sets a React-controlled input/select identified by a CSS selector. */
export async function setControlValue(
  view: Bun.WebView,
  selector: string,
  value: string,
  timeoutMs = 15000,
): Promise<boolean> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const set =
      (await view.evaluate(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) return false;
      const proto = el.tagName === "SELECT"
        ? window.HTMLSelectElement.prototype
        : el.tagName === "TEXTAREA"
          ? window.HTMLTextAreaElement.prototype
          : window.HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, "value").set;
      setter.call(el, ${JSON.stringify(value)});
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
      return true;
    })()`)) ?? false;
    if (set) return true;
    await Bun.sleep(200);
  }
  return false;
}

/** Waits until the rendered text no longer contains `text`. */
export async function waitForTextGone(
  view: Bun.WebView,
  text: string,
  timeoutMs = 15000,
): Promise<boolean> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (!(await bodyText(view)).includes(text)) return true;
    await Bun.sleep(400);
  }
  return false;
}
