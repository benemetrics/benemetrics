import React from "react";
import { createRoot } from "react-dom/client";
import { App } from "./src/App";
import { bootstrapOidc } from "./src/lib/oidc";
import "./src/styles.css";

const root = createRoot(document.getElementById("root")!);

// Resolve the OIDC session before rendering: an active provider sends the
// browser into the authorization-code flow from startup, and the callback
// exchanges its code before the router reads the URL.
void bootstrapOidc().finally(() => {
  root.render(
    <React.StrictMode>
      <App />
    </React.StrictMode>,
  );
});
