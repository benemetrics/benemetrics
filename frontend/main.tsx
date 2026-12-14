import React from "react";
import { hydrateRoot } from "react-dom/client";
import { App } from "./src/App";
import { bootstrapOidc } from "./src/lib/oidc";
import "./src/styles.css";

void bootstrapOidc().finally(() => {
  hydrateRoot(document.getElementById("root")!,
    <React.StrictMode>
      <App />
    </React.StrictMode>,
  );
});
