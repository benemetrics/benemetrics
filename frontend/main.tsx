import React from "react";
import { hydrateRoot } from "react-dom/client";
import { App } from "./src/App";
import { bootstrapOidc } from "./src/lib/oidc";
import { preloadAll } from "./src/lib/preload";
import "./src/styles.css";

void bootstrapOidc().finally(() => {
  hydrateRoot(document.getElementById("root")!,
    <React.StrictMode>
      <App />
    </React.StrictMode>,
  );
  (window.requestIdleCallback ?? ((run: () => void) => setTimeout(run, 1000)))(() => preloadAll());
});
