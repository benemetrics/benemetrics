import "./src/lib/self-tracking";
import * as Sentry from "@sentry/react";
import React, { useEffect } from "react";
import { hydrateRoot } from "react-dom/client";
import { App } from "./src/App";
import { bootstrapOidc } from "./src/lib/oidc";
import { preloadAll } from "./src/lib/preload";
import "./src/styles.css";

// After the first commit the router is listening, so the page moves on from
// the callback URL the server rendered.
function Continue({ to }: { to: string }) {
  useEffect(() => {
    history.replaceState(null, "", to);
    dispatchEvent(new PopStateEvent("popstate"));
  }, [to]);
  return null;
}

void bootstrapOidc().then((destination) => {
  if (destination === null) return;
  document.documentElement.classList.remove("signing-in");
  hydrateRoot(document.getElementById("root")!,
    <React.StrictMode>
      <Sentry.ErrorBoundary>
        <App />
        {destination && <Continue to={destination} />}
      </Sentry.ErrorBoundary>
    </React.StrictMode>,
  );
  (window.requestIdleCallback ?? ((run: () => void) => setTimeout(run, 1000)))(() => preloadAll());
});
