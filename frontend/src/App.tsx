import { lazy, Suspense, type ComponentType } from "react";
import { BrowserRouter, Navigate, Outlet, StaticRouter, useParams, useRoutes } from "react-router-dom";
import { RootLayout } from "./components/root-layout";
import { NotFoundPage } from "./components/not-found";
import { Skeleton } from "./components/ui-kit";

function lazyPage(load: () => Promise<{ default: ComponentType }>) {
  const Page = lazy(load);
  return (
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
  );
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
      { path: "/", element: lazyPage(() => import("./routes/index")) },
      { path: "/overview", element: lazyPage(() => import("./routes/index")) },
      { path: "/no-permissions", element: lazyPage(() => import("./routes/no-permissions")) },
      { path: "/notifications", element: lazyPage(() => import("./routes/notifications")) },
      { path: "/redirecting", element: lazyPage(() => import("./routes/redirecting")) },
      // The OIDC redirect target: bootstrapOidc() exchanges the code
      // before the router renders, so the element stays empty.
      { path: "/auth/callback", element: null },
      {
        path: "/settings",
        element: lazyPage(() => import("./routes/settings")),
        children: [
          {
            index: true,
            element: <Navigate to="/settings/permissions" replace />,
          },
          { path: "permissions", element: lazyPage(() => import("./routes/settings.permissions")) },
          { path: "retention", element: lazyPage(() => import("./routes/settings.retention")) },
          { path: "jobs", element: lazyPage(() => import("./routes/settings.jobs")) },
        ],
      },
      {
        path: "/projects/:projectId",
        element: <UuidParams />,
        children: [
          { index: true, element: lazyPage(() => import("./routes/projects.$projectId.index")) },
          { path: "flags", element: lazyPage(() => import("./routes/projects.$projectId.flags")) },
          {
            path: "apps/:appId",
            element: lazyPage(() => import("./routes/projects.$projectId.apps.$appId")),
            children: [
              { index: true, element: lazyPage(() => import("./routes/projects.$projectId.apps.$appId.index")) },
              { path: "alerts", element: lazyPage(() => import("./routes/projects.$projectId.apps.$appId.alerts")) },
              { path: "events", element: lazyPage(() => import("./routes/projects.$projectId.apps.$appId.events")) },
              { path: "events/:eventId", element: lazyPage(() => import("./routes/projects.$projectId.apps.$appId.events.$eventId")) },
              { path: "issues/:issueId", element: lazyPage(() => import("./routes/projects.$projectId.apps.$appId.issues.$issueId")) },
              { path: "log-setup", element: lazyPage(() => import("./routes/projects.$projectId.apps.$appId.log-setup")) },
              { path: "metrics-setup", element: lazyPage(() => import("./routes/projects.$projectId.apps.$appId.metrics-setup")) },
              { path: "performance", element: lazyPage(() => import("./routes/projects.$projectId.apps.$appId.performance")) },
              { path: "releases", element: lazyPage(() => import("./routes/projects.$projectId.apps.$appId.releases")) },
            ],
          },
        ],
      },
      { path: "*", element: <NotFoundPage /> },
    ],
  },
];

function Routes() {
  return useRoutes(routes);
}

export function App({ location }: { location?: string } = {}) {
  return location === undefined
    ? <BrowserRouter><Routes /></BrowserRouter>
    : <StaticRouter location={location}><Routes /></StaticRouter>;
}
