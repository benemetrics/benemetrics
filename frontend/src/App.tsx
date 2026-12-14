import { BrowserRouter, Navigate, Outlet, StaticRouter, useParams, useRoutes } from "react-router-dom";
import { RootLayout } from "./components/root-layout";
import { NotFoundPage } from "./components/not-found";
import IndexPage from "./routes/index";
import NoPermissionsPage from "./routes/no-permissions";
import RedirectingPage from "./routes/redirecting";
import SettingsLayout from "./routes/settings";
import SettingsPermissionsPage from "./routes/settings.permissions";
import SettingsRetentionPage from "./routes/settings.retention";
import SettingsJobsPage from "./routes/settings.jobs";
import NotificationsPage from "./routes/notifications";
import ProjectPage from "./routes/projects.$projectId.index";
import ProjectFlagsPage from "./routes/projects.$projectId.flags";
import AppLayout from "./routes/projects.$projectId.apps.$appId";
import AppIssuesPage from "./routes/projects.$projectId.apps.$appId.index";
import AppAlertsPage from "./routes/projects.$projectId.apps.$appId.alerts";
import AppEventsPage from "./routes/projects.$projectId.apps.$appId.events";
import EventDetailPage from "./routes/projects.$projectId.apps.$appId.events.$eventId";
import IssueDetailPage from "./routes/projects.$projectId.apps.$appId.issues.$issueId";
import AppLogSetupPage from "./routes/projects.$projectId.apps.$appId.log-setup";
import AppMetricsSetupPage from "./routes/projects.$projectId.apps.$appId.metrics-setup";
import AppPerformancePage from "./routes/projects.$projectId.apps.$appId.performance";
import AppReleasesPage from "./routes/projects.$projectId.apps.$appId.releases";

function UuidParams() {
  const { projectId, appId } = useParams();
  const uuid = /^[0-9a-f-]{36}$/i;
  return uuid.test(projectId!) && (!appId || uuid.test(appId)) ? <Outlet /> : <NotFoundPage />;
}

const routes = [
  {
    element: <RootLayout />,
    children: [
      { path: "/", element: <IndexPage /> },
      { path: "/overview", element: <IndexPage /> },
      { path: "/no-permissions", element: <NoPermissionsPage /> },
      { path: "/notifications", element: <NotificationsPage /> },
      { path: "/redirecting", element: <RedirectingPage /> },
      // The OIDC redirect target: bootstrapOidc() exchanges the code
      // before the router renders, so the element stays empty.
      { path: "/auth/callback", element: null },
      {
        path: "/settings",
        element: <SettingsLayout />,
        children: [
          {
            index: true,
            element: <Navigate to="/settings/permissions" replace />,
          },
          { path: "permissions", element: <SettingsPermissionsPage /> },
          { path: "retention", element: <SettingsRetentionPage /> },
          { path: "jobs", element: <SettingsJobsPage /> },
        ],
      },
      {
        path: "/projects/:projectId",
        element: <UuidParams />,
        children: [
          { index: true, element: <ProjectPage /> },
          { path: "flags", element: <ProjectFlagsPage /> },
          {
            path: "apps/:appId",
            element: <AppLayout />,
            children: [
              { index: true, element: <AppIssuesPage /> },
              { path: "alerts", element: <AppAlertsPage /> },
              { path: "events", element: <AppEventsPage /> },
              { path: "events/:eventId", element: <EventDetailPage /> },
              { path: "issues/:issueId", element: <IssueDetailPage /> },
              { path: "log-setup", element: <AppLogSetupPage /> },
              { path: "metrics-setup", element: <AppMetricsSetupPage /> },
              { path: "performance", element: <AppPerformancePage /> },
              { path: "releases", element: <AppReleasesPage /> },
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
