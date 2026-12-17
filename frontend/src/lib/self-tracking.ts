import * as Sentry from "@sentry/react";
import { useEffect } from "react";
import { createRoutesFromChildren, matchRoutes, useLocation, useNavigationType } from "react-router-dom";
import authEnv from "./auth-env";

if (authEnv.SENTRY_DSN_FRONTEND)
  Sentry.init({
    dsn: authEnv.SENTRY_DSN_FRONTEND,
    tracesSampleRate: 1,
    integrations: [
      Sentry.reactRouterV7BrowserTracingIntegration({
        useEffect,
        useLocation,
        useNavigationType,
        createRoutesFromChildren,
        matchRoutes,
      }),
    ],
    tracePropagationTargets: [/^\/api\//],
  });
