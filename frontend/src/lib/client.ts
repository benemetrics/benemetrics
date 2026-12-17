import { treaty } from "@elysiajs/eden";
import type { App } from "../../../backend";
import { ApiError, authorizedFetch } from "./api";

export const client = treaty<App>("", {
  keepDomain: true,
  parseDate: false,
  fetcher: ((url, init) => authorizedFetch(String(url), init)) as typeof fetch,
});

type Answer<T> = {
  data: T;
  error: { status: unknown; value: unknown } | null;
  response?: Response | undefined;
};

/** What a successful answer carries: the no-op `OK` of a delete outside the scope is not data. */
export type Payload<T> = Exclude<T, null | "OK">;

/** The data a request function (such as `client.api.projects.get`) answers with. */
export type Data<F extends (...args: never[]) => Promise<{ data: unknown }>> = Payload<
  Awaited<ReturnType<F>>["data"]
>;

/** The option that lets an effect's abort signal cancel a request. */
export const abortable = (signal?: AbortSignal) => (signal ? { fetch: { signal } } : {});

/** The data of a request, or an `ApiError` for any status outside 2xx. */
export async function call<T>(request: Promise<Answer<T>>): Promise<Payload<T>> {
  const { data, error, response } = await request;
  if (error) {
    const { value } = error;
    const message = value instanceof Error ? value.message : (value as { error?: unknown } | null)?.error;
    throw new ApiError(
      Number(error.status),
      typeof message === "string" ? message : `${error.status} ${response?.statusText ?? ""}`.trim(),
      value,
    );
  }
  return data as Payload<T>;
}
