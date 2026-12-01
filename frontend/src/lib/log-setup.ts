import {
  baselineTargets,
  mappingFor,
  newPipeline,
  type Mapping,
  type Pipeline,
  type FieldType,
} from "shared/log-pipeline";
import type { LogConfig } from "shared/apps";

export function pipelineFor(config: LogConfig | null): Pipeline {
  const base = newPipeline("default", "log-mapping");
  base.samples = base.samples.split("\n")[0] ?? "";
  if (!config) return base;
  const mappings = config.mappings.filter((m) => base.targets.some((t) => t.name === m.target));
  return { ...base, ...config, mappings };
}

export function sourceType(value: unknown): FieldType {
  if (Array.isArray(value)) return "list";
  if (value !== null && typeof value === "object") return "map";
  if (typeof value === "number") return "number";
  if (typeof value === "boolean") return "boolean";
  return "text";
}

export function assignSource(p: Pipeline, target: string, source: string): Pipeline {
  const field = baselineTargets().find((t) => t.name === target);
  if (!field) return p;
  const mapping: Mapping = {
    target,
    kind: "field",
    source,
    ...(target === "level"
      ? { coerce: "level" as const }
      : field.type === "timestamp"
        ? { coerce: "timestamp" as const }
        : {}),
  };
  return {
    ...p,
    targets: baselineTargets(),
    mappings: [...p.mappings.filter((m) => m.target !== target), ...(source ? [mapping] : [])],
  };
}

export function mappingRows(p: Pipeline, sources: string[]) {
  const required = baselineTargets()
    .filter((t) => t.required)
    .map((t) => ({
      target: t.name,
      source: mappingFor(p, t.name)?.source ?? "",
      required: true,
    }));
  const assigned = new Set(required.map((r) => r.source));
  return [
    ...required,
    ...sources
      .filter((s) => !assigned.has(s))
      .map((source) => ({
        source,
        target:
          p.mappings.find(
            (m) =>
              m.source === source &&
              !baselineTargets().some((t) => t.name === m.target && t.required),
          )?.target ?? "",
        required: false,
      })),
  ];
}

export function kubernetesYaml(dsnValue: string) {
  const dsn = new URL(dsnValue);
  const endpoint = `${dsn.origin}/api/${dsn.pathname.slice(1)}/logs`;
  return `apiVersion: v1
kind: Secret
metadata:
  name: benemetrics-ingest
type: Opaque
stringData:
  public-key: ${JSON.stringify(decodeURIComponent(dsn.username))}
---
apiVersion: v1
kind: ConfigMap
metadata:
  name: benemetrics-vector
data:
  vector.yaml: |
    data_dir: /var/lib/vector
    sources:
      app_logs:
        type: file
        include: ["/var/log/app/*.log"]
        read_from: beginning
    sinks:
      benemetrics:
        type: http
        inputs: [app_logs]
        uri: ${JSON.stringify(endpoint)}
        method: post
        encoding:
          codec: text
        framing:
          method: newline_delimited
        # Within the endpoint's limits (100 lines, 1 MiB): Vector drops a
        # batch the server rejects with a 4xx instead of retrying it.
        batch:
          max_events: 100
          max_bytes: 1000000
        request:
          headers:
            Content-Type: application/x-ndjson
            X-Glitchlog-Key: "\${BENEMETRICS_KEY}"
---
apiVersion: v1
kind: Pod
metadata:
  name: app-with-benemetrics
spec:
  containers:
    - name: app
      image: YOUR_APP_IMAGE
      # Configure your app to write one log record per line here.
      volumeMounts:
        - name: app-logs
          mountPath: /var/log/app
    - name: vector
      image: timberio/vector:0.51.1-alpine
      args: ["--config", "/etc/vector/vector.yaml"]
      env:
        - name: BENEMETRICS_KEY
          valueFrom:
            secretKeyRef:
              name: benemetrics-ingest
              key: public-key
      volumeMounts:
        - name: app-logs
          mountPath: /var/log/app
          readOnly: true
        - name: vector-config
          mountPath: /etc/vector
          readOnly: true
        - name: vector-data
          mountPath: /var/lib/vector
  volumes:
    - name: app-logs
      emptyDir: {}
    - name: vector-data
      emptyDir: {}
    - name: vector-config
      configMap:
        name: benemetrics-vector
`;
}
