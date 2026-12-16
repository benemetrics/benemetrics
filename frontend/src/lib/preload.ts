import { matchRoutes, type RouteObject } from "react-router-dom";

type Handle = { preload?: () => unknown };

let routes: RouteObject[] = [];

export const setRoutes = (next: RouteObject[]) => {
  routes = next;
};

const start = ({ handle }: RouteObject) => {
  void Promise.resolve((handle as Handle | undefined)?.preload?.()).catch(() => {});
};

export const preload = (path: string) => {
  for (const { route } of matchRoutes(routes, path) ?? []) start(route);
};

export const preloadAll = (list = routes) => {
  for (const route of list) {
    start(route);
    if (route.children) preloadAll(route.children);
  }
};
