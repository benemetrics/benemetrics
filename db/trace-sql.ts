import type { SQL } from "bun";
import type { Observability } from "../backend/observability";

type Span = Observability["span"];

const attributes = { "db.system": "postgresql" };

function traceQuery(query: any, text: string, span: Span): any {
  return new Proxy(query, {
    get(target, property) {
      if (property === "then")
        return (resolve: any, reject: any) => span({ name: text, op: "db", attributes }, () => target.then(resolve, reject));
      const value = Reflect.get(target, property, target);
      if (typeof value !== "function") return value;
      return (...args: any[]) => {
        const result = value.apply(target, args);
        return typeof result?.then === "function" ? traceQuery(result, text, span) : result;
      };
    },
  });
}

export function traceSql(client: SQL, span: Span): SQL {
  return new Proxy(client, {
    apply: (target, thisArg, args) =>
      traceQuery(Reflect.apply(target, thisArg, args), String(args[0]?.join?.("?") ?? args[0]), span),
    get(target, property) {
      const value = Reflect.get(target, property, target);
      if (property === "unsafe") return (text: string, params?: unknown[]) => traceQuery(target.unsafe(text, params), text, span);
      if (property === "begin" || property === "savepoint")
        return (...args: any[]) => {
          const callback = args.pop();
          return span({ name: property, op: "db.transaction", attributes }, () =>
            value.call(target, ...args, (transaction: SQL) => callback(traceSql(transaction, span))),
          );
        };
      return typeof value === "function" ? value.bind(target) : value;
    },
  }) as SQL;
}
