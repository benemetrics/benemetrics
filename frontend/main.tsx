import React, { useEffect, useState } from "react";
import { hydrateRoot } from "react-dom/client";
import { App } from "./src/App";
import { bootstrapOidc } from "./src/lib/oidc";
import "./src/styles.css";

const location = window.location.pathname + window.location.search;

function ClientApp() {
  const [hydrated, setHydrated] = useState(false);
  useEffect(() => setHydrated(true), []);
  return <App location={hydrated ? undefined : location} />;
}

void bootstrapOidc().finally(() => {
  hydrateRoot(document.getElementById("root")!,
    <React.StrictMode>
      <ClientApp />
    </React.StrictMode>,
  );
});
