import * as Sentry from "@sentry/react";
import { lazy, Suspense, type ComponentType } from "react";
import { BrowserRouter, Navigate, Outlet, StaticRouter, useParams, useRoutes } from "react-router-dom";
import { RootLayout } from "./components/root-layout";
import { NotFoundPage } from "./components/not-found";
import { Skeleton } from "./components/ui-kit";
import { setRoutes } from "./lib/preload";

function page(load: () => Promise<{ default: ComponentType }>) {
  const Page = lazy(load);
  return {
    handle: { preload: load },
    element: (
      <Suspense
        fallback={
          <div role="status" aria-label="Loading page" className="space-y-3 p-6">
            <Skeleton className="h-6 w-1/3" />
            <Skeleton className="h-40 w-full" />
          </div>
        }
      >
        <Page />
      </Suspense>
    ),
  };
}

function UuidParams() {
  const { projectId, appId } = useParams();
  const uuid = /^[0-9a-f-]{36}$/i;
  return uuid.test(projectId!) && (!appId || uuid.test(appId)) ? <Outlet /> : <NotFoundPage />;
}

const routes = [
  {
    element: <RootLayout />,
    children: [
      { path: "/", ...page(() => import("./routes/index")) },
      { path: "/overview", ...page(() => import("./routes/index")) },
      { path: "/no-permissions", ...page(() => import("./routes/no-permissions")) },
      { path: "/notifications", ...page(() => import("./routes/notifications")) },
      { path: "/redirecting", ...page(() => import("./routes/redirecting")) },
      // The OIDC redirect target: bootstrapOidc() exchanges the code
      // before the router renders, so the element stays empty.
      { path: "/auth/callback", element: null },
      {
        path: "/settings",
        ...page(() => import("./routes/settings")),
        children: [
          {
            index: true,
            element: <Navigate to="/settings/permissions" replace />,
          },
          { path: "permissions", ...page(() => import("./routes/settings.permissions")) },
          { path: "retention", ...page(() => import("./routes/settings.retention")) },
          { path: "jobs", ...page(() => import("./routes/settings.jobs")) },
          { path: "integrations", ...page(() => import("./routes/settings.integrations")) },
        ],
      },
      {
        path: "/projects/:projectId",
        element: <UuidParams />,
        children: [
          { index: true, ...page(() => import("./routes/projects.$projectId.index")) },
          { path: "flags", ...page(() => import("./routes/projects.$projectId.flags")) },
          {
            path: "apps/:appId",
            ...page(() => import("./routes/projects.$projectId.apps.$appId")),
            children: [
              { index: true, ...page(() => import("./routes/projects.$projectId.apps.$appId.index")) },
              { path: "api", ...page(() => import("./routes/projects.$projectId.apps.$appId.api")) },
              { path: "ai", ...page(() => import("./routes/projects.$projectId.apps.$appId.ai")) },
              { path: "alerts", ...page(() => import("./routes/projects.$projectId.apps.$appId.alerts")) },
              { path: "events", ...page(() => import("./routes/projects.$projectId.apps.$appId.events")) },
              { path: "events/:eventId", ...page(() => import("./routes/projects.$projectId.apps.$appId.events.$eventId")) },
              { path: "issues/:issueId", ...page(() => import("./routes/projects.$projectId.apps.$appId.issues.$issueId")) },
              { path: "llm", ...page(() => import("./routes/projects.$projectId.apps.$appId.llm")) },
              { path: "llm/:traceId", ...page(() => import("./routes/projects.$projectId.apps.$appId.llm.$traceId")) },
              { path: "llm-inbox", ...page(() => import("./routes/projects.$projectId.apps.$appId.llm-inbox")) },
              { path: "llm-review", ...page(() => import("./routes/projects.$projectId.apps.$appId.llm-review")) },
              { path: "llm-setup", ...page(() => import("./routes/projects.$projectId.apps.$appId.llm-setup")) },
              { path: "log-setup", ...page(() => import("./routes/projects.$projectId.apps.$appId.log-setup")) },
              { path: "metrics-setup", ...page(() => import("./routes/projects.$projectId.apps.$appId.metrics-setup")) },
              { path: "performance", ...page(() => import("./routes/projects.$projectId.apps.$appId.performance")) },
              { path: "releases", ...page(() => import("./routes/projects.$projectId.apps.$appId.releases")) },
              { path: "settings", ...page(() => import("./routes/projects.$projectId.apps.$appId.settings")) },
            ],
          },
        ],
      },
      { path: "*", element: <NotFoundPage /> },
    ],
  },
];

setRoutes(routes);

const useSentryRoutes = Sentry.wrapUseRoutesV7(useRoutes);

function Routes() {
  return useSentryRoutes(routes);
}

export function App({ location }: { location?: string } = {}) {
  return location === undefined
    ? <BrowserRouter><Routes /></BrowserRouter>
    : <StaticRouter location={location}><Routes /></StaticRouter>;
}
