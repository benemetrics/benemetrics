{{/*
A generated credential, drawn once per render: the Secret and the checksums of
the pods that read it must see the same value, or the first upgrade, which
reads the stored one back, restarts them.
*/}}
{{- define "benemetrics.generated" -}}
{{- $values := .context.Values -}}
{{- if not (hasKey $values "_generated") -}}
{{- $_ := set $values "_generated" (dict) -}}
{{- end -}}
{{- if not (hasKey $values._generated .name) -}}
{{- $_ := set $values._generated .name (randAlphaNum (int .length)) -}}
{{- end -}}
{{- get $values._generated .name -}}
{{- end -}}

{{/*
The chart name, overridable.
*/}}
{{- define "benemetrics.name" -}}
{{- default .Chart.Name .Values.nameOverride | trunc 63 | trimSuffix "-" -}}
{{- end -}}

{{/*
The fully qualified release name.
*/}}
{{- define "benemetrics.fullname" -}}
{{- if .Values.fullnameOverride -}}
{{- .Values.fullnameOverride | trunc 63 | trimSuffix "-" -}}
{{- else -}}
{{- $name := default .Chart.Name .Values.nameOverride -}}
{{- if contains $name .Release.Name -}}
{{- .Release.Name | trunc 63 | trimSuffix "-" -}}
{{- else -}}
{{- printf "%s-%s" .Release.Name $name | trunc 63 | trimSuffix "-" -}}
{{- end -}}
{{- end -}}
{{- end -}}

{{- define "benemetrics.chart" -}}
{{- printf "%s-%s" .Chart.Name .Chart.Version | replace "+" "_" | trunc 63 | trimSuffix "-" -}}
{{- end -}}

{{/*
The key that seals the stored tracker and alert credentials: 32 bytes, base64
encoded. Generated once and read back from the Secret. A chart that cannot read
the Secret back on an upgrade must not draw a new one: every sealed credential
would become unreadable.
*/}}
{{- define "benemetrics.encryptionKey" -}}
{{- if .Values.encryption.key -}}
{{- .Values.encryption.key -}}
{{- else -}}
{{- $secret := lookup "v1" "Secret" .Release.Namespace (include "benemetrics.secretName" .) -}}
{{- if and .Release.IsUpgrade (not $secret) -}}
{{- fail "Cannot recover the existing encryption key; set encryption.key for this upgrade" -}}
{{- end -}}
{{- $stored := get (default dict (default dict $secret).data) "encryption-key" | default "" | b64dec -}}
{{- default (include "benemetrics.generated" (dict "context" . "name" "encryption" "length" 32) | b64enc) $stored -}}
{{- end -}}
{{- end -}}

{{/*
The NATS password. Generated once and read back from the
secret, like the Postgres password.
*/}}
{{- define "benemetrics.natsAuthPassword" -}}
{{- if .Values.nats.auth.password -}}
{{- .Values.nats.auth.password -}}
{{- else -}}
{{- $existing := (lookup "v1" "Secret" .Release.Namespace (include "benemetrics.secretName" .)) -}}
{{- $stored := get (default (dict) $existing.data) "nats-auth-password" | b64dec -}}
{{- if $stored -}}
{{- $stored -}}
{{- else if .Release.IsUpgrade -}}
{{- fail "Cannot recover the existing NATS password; set nats.auth.password for this upgrade" -}}
{{- else -}}
{{- include "benemetrics.generated" (dict "context" . "name" "nats-auth" "length" 24) -}}
{{- end -}}
{{- end -}}
{{- end -}}

{{- define "benemetrics.clickhouseNatsDeployed" -}}
{{- $deployment := lookup "apps/v1" "Deployment" .Release.Namespace (printf "%s-backend" (include "benemetrics.fullname" .)) | default dict -}}
{{- $ref := "" -}}
{{- $value := "" -}}
{{- range (dig "spec" "template" "spec" "containers" (list) $deployment) -}}
{{- if eq .name "backend" -}}
{{- range .env -}}
{{- if eq .name "CLICKHOUSE_NATS_PASSWORD" -}}
{{- if .value -}}
{{- $ref = "value" -}}
{{- $value = .value -}}
{{- else if dig "valueFrom" "secretKeyRef" "name" "" . -}}
{{- $ref = printf "%s/%s" (dig "valueFrom" "secretKeyRef" "name" "" .) (dig "valueFrom" "secretKeyRef" "key" "" .) -}}
{{- end -}}
{{- end -}}
{{- end -}}
{{- end -}}
{{- end -}}
{{- toJson (dict "ref" $ref "value" $value) -}}
{{- end -}}

{{- define "benemetrics.clickhouseNatsPassword" -}}
{{- if .Values.clickhouse.natsPassword -}}
{{- .Values.clickhouse.natsPassword -}}
{{- else -}}
{{- $secret := lookup "v1" "Secret" .Release.Namespace (include "benemetrics.secretName" .) | default dict -}}
{{- $password := get (default dict $secret.data) "clickhouse-nats-password" | default "" | b64dec -}}
{{- if and (not $password) .Release.IsUpgrade -}}
{{- $password = (include "benemetrics.clickhouseNatsDeployed" . | fromJson).value -}}
{{- if not $password -}}
{{- fail "Cannot recover the existing ClickHouse NATS password; set clickhouse.natsPassword for this upgrade" -}}
{{- end -}}
{{- end -}}
{{- if $password -}}
{{- $password -}}
{{- else if .Values.dependencies.nats.enabled -}}
{{- include "benemetrics.generated" (dict "context" . "name" "clickhouse-nats" "length" 32) -}}
{{- else -}}
{{- fail "clickhouse.natsPassword is required when using external NATS" -}}
{{- end -}}
{{- end -}}
{{- end -}}

{{- define "benemetrics.clickhousePassword" -}}
{{- if .Values.clickhouse.password -}}
{{- .Values.clickhouse.password -}}
{{- else -}}
{{- $secret := lookup "v1" "Secret" .Release.Namespace (include "benemetrics.secretName" .) | default dict -}}
{{- $data := default dict $secret.data -}}
{{- $password := get $data "clickhouse-password" | default "" | b64dec -}}
{{- if $password -}}
{{- $password -}}
{{- else if and .Values.dependencies.clickhouse.enabled (not .Values.dependencies.clickhouse.skipUserSetup) -}}
{{- if and .Release.IsUpgrade (not (hasKey $data "clickhouse-password")) -}}
{{- fail "Cannot recover the existing ClickHouse password; set clickhouse.password for this upgrade" -}}
{{- end -}}
{{- include "benemetrics.generated" (dict "context" . "name" "clickhouse" "length" 40) -}}
{{- end -}}
{{- end -}}
{{- end -}}

{{/*
Where the ClickHouse NATS user's password is read from: an existing Secret
when one is configured, the chart's Secret otherwise.
*/}}
{{- define "benemetrics.clickhouseNatsSecretName" -}}
{{- default (include "benemetrics.secretName" .) .Values.clickhouse.natsExistingSecret -}}
{{- end -}}

{{- define "benemetrics.clickhouseNatsSecretKey" -}}
{{- ternary .Values.clickhouse.natsExistingSecretKey "clickhouse-nats-password" (not (empty .Values.clickhouse.natsExistingSecret)) -}}
{{- end -}}

{{/*
What every container drops: it cannot gain privileges or keep any capability.
*/}}
{{- define "benemetrics.containerSecurityContext" -}}
allowPrivilegeEscalation: false
capabilities:
  drop:
    - ALL
{{- end -}}

{{- define "benemetrics.labels" -}}
helm.sh/chart: {{ include "benemetrics.chart" . }}
{{ include "benemetrics.selectorLabels" . }}
app.kubernetes.io/version: {{ .Chart.AppVersion | quote }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
{{- end -}}

{{- define "benemetrics.selectorLabels" -}}
app.kubernetes.io/name: {{ include "benemetrics.name" . }}
app.kubernetes.io/instance: {{ .Release.Name }}
{{- end -}}

{{- define "benemetrics.serviceAccountName" -}}
{{- if .Values.serviceAccount.create -}}
{{- default (include "benemetrics.fullname" .) .Values.serviceAccount.name -}}
{{- else -}}
{{- default "default" .Values.serviceAccount.name -}}
{{- end -}}
{{- end -}}

{{/*
The name of the secret that holds the sensitive configuration.
*/}}
{{- define "benemetrics.secretName" -}}
{{- printf "%s-secrets" (include "benemetrics.fullname" .) -}}
{{- end -}}

{{/*
The Postgres password of the bundled instance. A generated password survives
an upgrade: it is read back from the secret, so the database never sees a
rotated credential under a running instance.
*/}}
{{- define "benemetrics.postgresSecretName" -}}
{{- default (include "benemetrics.secretName" .) .Values.dependencies.postgres.existingSecret -}}
{{- end -}}

{{- define "benemetrics.postgresSecretKey" -}}
{{- ternary .Values.dependencies.postgres.existingSecretKey "postgres-password" (not (empty .Values.dependencies.postgres.existingSecret)) -}}
{{- end -}}

{{- define "benemetrics.postgresPassword" -}}
{{- if .Values.dependencies.postgres.existingSecret -}}
{{- else if .Values.database.password -}}
{{- .Values.database.password -}}
{{- else -}}
{{- $existing := (lookup "v1" "Secret" .Release.Namespace (include "benemetrics.secretName" .)) -}}
{{- $stored := get (default (dict) $existing.data) "postgres-password" | b64dec -}}
{{- default (include "benemetrics.generated" (dict "context" . "name" "postgres" "length" 24)) $stored -}}
{{- end -}}
{{- end -}}

{{/*
The object store credentials of the bundled instance.
*/}}
{{- define "benemetrics.objectStorageAccessKeyId" -}}
{{- if .Values.objectStorage.accessKeyId -}}
{{- .Values.objectStorage.accessKeyId -}}
{{- else -}}
{{- $existing := (lookup "v1" "Secret" .Release.Namespace (include "benemetrics.secretName" .)) -}}
{{- $stored := get (default (dict) $existing.data) "object-storage-access-key-id" | b64dec -}}
{{- if $stored -}}
{{- $stored -}}
{{- else if .Release.IsUpgrade -}}
{{- fail "Cannot recover the existing object storage access key; set objectStorage.accessKeyId for this upgrade" -}}
{{- else if .Values.dependencies.objectStorage.enabled -}}
{{- include "benemetrics.generated" (dict "context" . "name" "s3-access-key" "length" 20) -}}
{{- else -}}
{{- fail "objectStorage.accessKeyId is required for external object storage" -}}
{{- end -}}
{{- end -}}
{{- end -}}

{{- define "benemetrics.objectStorageSecretAccessKey" -}}
{{- if .Values.objectStorage.secretAccessKey -}}
{{- .Values.objectStorage.secretAccessKey -}}
{{- else -}}
{{- $existing := (lookup "v1" "Secret" .Release.Namespace (include "benemetrics.secretName" .)) -}}
{{- $stored := get (default (dict) $existing.data) "object-storage-secret-access-key" | b64dec -}}
{{- if $stored -}}
{{- $stored -}}
{{- else if .Release.IsUpgrade -}}
{{- fail "Cannot recover the existing object storage secret key; set objectStorage.secretAccessKey for this upgrade" -}}
{{- else if .Values.dependencies.objectStorage.enabled -}}
{{- include "benemetrics.generated" (dict "context" . "name" "s3-secret-key" "length" 40) -}}
{{- else -}}
{{- fail "objectStorage.secretAccessKey is required for external object storage" -}}
{{- end -}}
{{- end -}}
{{- end -}}

{{/*
The service names of the bundled dependencies.
*/}}
{{- define "benemetrics.postgresHost" -}}
{{- if .Values.dependencies.postgres.enabled -}}
{{- printf "%s-postgres" (include "benemetrics.fullname" .) -}}
{{- else -}}
{{- fail "database.url is required when dependencies.postgres.enabled is false" -}}
{{- end -}}
{{- end -}}

{{- define "benemetrics.natsHost" -}}
{{- printf "%s-nats" (include "benemetrics.fullname" .) -}}
{{- end -}}

{{- define "benemetrics.natsPort" -}}
4222
{{- end -}}

{{- define "benemetrics.clickhouseHost" -}}
{{- if .Values.dependencies.clickhouse.enabled -}}
{{- printf "%s-clickhouse" (include "benemetrics.fullname" .) -}}
{{- else -}}
{{- required "clickhouse.host is required when dependencies.clickhouse.enabled is false" .Values.clickhouse.host -}}
{{- end -}}
{{- end -}}

{{- define "benemetrics.objectStorageEndpoint" -}}
{{- if .Values.dependencies.objectStorage.enabled -}}
{{- printf "http://%s-objectstorage:9000" (include "benemetrics.fullname" .) -}}
{{- else -}}
{{- required "objectStorage.endpoint is required when dependencies.objectStorage.enabled is false" .Values.objectStorage.endpoint -}}
{{- end -}}
{{- end -}}

{{/*
The URL the ClickHouse engine tables use to reach NATS. It is resolved from
ClickHouse's point of view, not the API pods'.
*/}}
{{- define "benemetrics.clickhouseNatsUrl" -}}
{{- if .Values.clickhouse.natsUrl -}}
{{- .Values.clickhouse.natsUrl -}}
{{- else if .Values.dependencies.nats.enabled -}}
{{- printf "%s:4222" (include "benemetrics.natsHost" .) -}}
{{- else -}}
{{- required "clickhouse.natsUrl is required when the bundled NATS is disabled" "" -}}
{{- end -}}
{{- end -}}

{{/*
The NATS servers the API and the consumer connect to.
*/}}
{{- define "benemetrics.natsServers" -}}
{{- if .Values.nats.servers -}}
{{- .Values.nats.servers -}}
{{- else if .Values.dependencies.nats.enabled -}}
{{- printf "nats://%s:4222" (include "benemetrics.natsHost" .) -}}
{{- else -}}
{{- required "nats.servers is required when dependencies.nats.enabled is false" "" -}}
{{- end -}}
{{- end -}}

{{/*
The Redis URL the API and the consumer connect to.
*/}}
{{- define "benemetrics.valkeyUrl" -}}
{{- if .Values.valkey.url -}}
{{- .Values.valkey.url -}}
{{- else if .Values.dependencies.valkey.enabled -}}
{{- printf "redis://:$(VALKEY_PASSWORD)@%s-valkey:%v" (include "benemetrics.fullname" .) .Values.valkey.port -}}
{{- else -}}
{{- required "valkey.url or valkey.existingSecret is required when dependencies.valkey.enabled is false" "" -}}
{{- end -}}
{{- end -}}

{{/*
"true" when the API and the consumer use the bundled Valkey, and so need its
password in their environment.
*/}}
{{- define "benemetrics.valkeyBundled" -}}
{{- if and (not .Values.valkey.url) (not .Values.valkey.existingSecret) .Values.dependencies.valkey.enabled -}}
true
{{- end -}}
{{- end -}}

{{- define "benemetrics.valkeySecretName" -}}
{{- default (include "benemetrics.secretName" .) .Values.dependencies.valkey.existingSecret -}}
{{- end -}}

{{- define "benemetrics.valkeySecretKey" -}}
{{- ternary .Values.dependencies.valkey.existingSecretKey "valkey-password" (not (empty .Values.dependencies.valkey.existingSecret)) -}}
{{- end -}}

{{/*
The bundled Valkey's password: generated once and kept in the chart Secret.
It only guards a cache, so an upgrade from a chart that had none generates it.
*/}}
{{- define "benemetrics.valkeyPassword" -}}
{{- $existing := (lookup "v1" "Secret" .Release.Namespace (include "benemetrics.secretName" .)) -}}
{{- $stored := get (default (dict) $existing.data) "valkey-password" | b64dec -}}
{{- default (include "benemetrics.generated" (dict "context" . "name" "valkey" "length" 32)) $stored -}}
{{- end -}}

{{/*
The Postgres URL of the API. The password is passed in: it is generated once
per render and shared by the secret and the bundled instance.
*/}}
{{/*
The DATABASE_URL of the API and the consumer. With a managed password of the
bundled Postgres the URL is built from it at runtime; Kubernetes expands
$(VAR) only for variables defined before it.
*/}}
{{- define "benemetrics.databaseEnv" -}}
{{- if .Values.dependencies.postgres.existingSecret }}
- name: DATABASE_PASSWORD
  valueFrom:
    secretKeyRef:
      name: {{ include "benemetrics.postgresSecretName" . | quote }}
      key: {{ include "benemetrics.postgresSecretKey" . | quote }}
- name: DATABASE_URL
  value: {{ include "benemetrics.databaseUrl" (dict "context" . "password" "$(DATABASE_PASSWORD)" "verbatim" true) | quote }}
{{- else }}
- name: DATABASE_URL
  valueFrom:
    secretKeyRef:
      name: {{ default (include "benemetrics.secretName" .) .Values.database.existingSecret | quote }}
      key: {{ ternary .Values.database.existingSecretKey "database-url" (not (empty .Values.database.existingSecret)) | quote }}
{{- end }}
{{- end -}}

{{- define "benemetrics.databaseUrl" -}}
{{- $ctx := .context -}}
{{- $password := ternary .password (.password | urlquery | replace "+" "%20") (default false .verbatim) -}}
{{- if $ctx.Values.database.url -}}
{{- $ctx.Values.database.url -}}
{{- else -}}
{{- $host := include "benemetrics.postgresHost" $ctx -}}
{{- $user := $ctx.Values.database.user | urlquery | replace "+" "%20" -}}
{{- $db := $ctx.Values.database.database | urlquery | replace "+" "%20" -}}
{{- $port := $ctx.Values.database.port -}}
{{- if $ctx.Values.database.sslMode -}}
{{- printf "postgres://%s:%s@%s:%v/%s?sslmode=%s" $user $password $host $port $db $ctx.Values.database.sslMode -}}
{{- else -}}
{{- printf "postgres://%s:%s@%s:%v/%s" $user $password $host $port $db -}}
{{- end -}}
{{- end -}}
{{- end -}}

{{/*
The environment the API, the ingest API and the consumer share: the stores
(Postgres, Valkey, NATS, ClickHouse, the object store) and the wait and
backlog settings. Kubernetes expands $(VAR) only for variables defined
before it, so the order is kept.
*/}}
{{- define "benemetrics.storeEnv" -}}
{{- include "benemetrics.databaseEnv" . | trim }}
{{- if include "benemetrics.valkeyBundled" . }}
- name: VALKEY_PASSWORD
  valueFrom:
    secretKeyRef:
      name: {{ include "benemetrics.valkeySecretName" . | quote }}
      key: {{ include "benemetrics.valkeySecretKey" . | quote }}
{{- end }}
- name: REDIS_URL
  {{- if .Values.valkey.existingSecret }}
  valueFrom:
    secretKeyRef:
      name: {{ .Values.valkey.existingSecret | quote }}
      key: {{ .Values.valkey.existingSecretKey | quote }}
  {{- else }}
  value: {{ include "benemetrics.valkeyUrl" . | quote }}
  {{- end }}
- name: NATS_SERVERS
  {{- if .Values.nats.existingSecret }}
  valueFrom:
    secretKeyRef:
      name: {{ .Values.nats.existingSecret | quote }}
      key: {{ .Values.nats.existingSecretKey | quote }}
  {{- else }}
  value: {{ include "benemetrics.natsServers" . | quote }}
  {{- end }}
- name: NATS_STREAM_MAX_BYTES
  value: {{ .Values.nats.streamMaxBytes | int64 | quote }}
- name: NATS_AUTH_USER
  valueFrom:
    secretKeyRef:
      name: {{ include "benemetrics.secretName" . }}
      key: nats-auth-user
- name: NATS_AUTH_PASSWORD
  valueFrom:
    secretKeyRef:
      {{- if .Values.nats.auth.existingSecret }}
      name: {{ .Values.nats.auth.existingSecret | quote }}
      key: {{ .Values.nats.auth.existingSecretKey | quote }}
      {{- else }}
      name: {{ include "benemetrics.secretName" . }}
      key: nats-auth-password
      {{- end }}
- name: CLICKHOUSE_NATS_USER
  value: {{ .Values.clickhouse.natsUser | quote }}
- name: CLICKHOUSE_NATS_PASSWORD
  valueFrom:
    secretKeyRef:
      name: {{ include "benemetrics.clickhouseNatsSecretName" . | quote }}
      key: {{ include "benemetrics.clickhouseNatsSecretKey" . | quote }}
- name: CLICKHOUSE_HOST
  value: {{ include "benemetrics.clickhouseHost" . | quote }}
- name: CLICKHOUSE_PORT
  value: {{ .Values.clickhouse.port | quote }}
- name: CLICKHOUSE_DATABASE
  value: {{ .Values.clickhouse.database | quote }}
- name: CLICKHOUSE_USER
  value: {{ .Values.clickhouse.user | quote }}
- name: CLICKHOUSE_PASSWORD
  valueFrom:
    secretKeyRef:
      name: {{ default (include "benemetrics.secretName" .) .Values.clickhouse.existingSecret | quote }}
      key: {{ ternary .Values.clickhouse.existingSecretKey "clickhouse-password" (not (empty .Values.clickhouse.existingSecret)) | quote }}
- name: CLICKHOUSE_NATS_URL
  value: {{ include "benemetrics.clickhouseNatsUrl" . | quote }}
- name: S3_ENDPOINT
  value: {{ include "benemetrics.objectStorageEndpoint" . | quote }}
- name: S3_BUCKET
  value: {{ .Values.objectStorage.bucket | quote }}
- name: S3_REGION
  value: {{ .Values.objectStorage.region | quote }}
- name: S3_ACCESS_KEY_ID
  valueFrom:
    secretKeyRef:
      {{- if .Values.objectStorage.existingSecret }}
      name: {{ .Values.objectStorage.existingSecret | quote }}
      key: {{ .Values.objectStorage.existingSecretKeys.accessKeyId | quote }}
      {{- else }}
      name: {{ include "benemetrics.secretName" . }}
      key: object-storage-access-key-id
      {{- end }}
- name: S3_SECRET_ACCESS_KEY
  valueFrom:
    secretKeyRef:
      {{- if .Values.objectStorage.existingSecret }}
      name: {{ .Values.objectStorage.existingSecret | quote }}
      key: {{ .Values.objectStorage.existingSecretKeys.secretAccessKey | quote }}
      {{- else }}
      name: {{ include "benemetrics.secretName" . }}
      key: object-storage-secret-access-key
      {{- end }}
- name: INIT_RETRY_ATTEMPTS
  value: {{ .Values.config.initRetryAttempts | quote }}
- name: INIT_RETRY_DELAY_MS
  value: {{ .Values.config.initRetryDelayMs | quote }}
- name: INGEST_BACKLOG_MB
  value: {{ .Values.config.ingestBacklogMb | quote }}
{{- end -}}
