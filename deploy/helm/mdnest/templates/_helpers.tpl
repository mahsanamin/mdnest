{{/* Expand the name of the chart. */}}
{{- define "mdnest.name" -}}
{{- default .Chart.Name .Values.nameOverride | trunc 63 | trimSuffix "-" -}}
{{- end -}}

{{/* Fully qualified app name. */}}
{{- define "mdnest.fullname" -}}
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

{{- define "mdnest.chart" -}}
{{- printf "%s-%s" .Chart.Name .Chart.Version | replace "+" "_" | trunc 63 | trimSuffix "-" -}}
{{- end -}}

{{/* Common labels. */}}
{{- define "mdnest.labels" -}}
helm.sh/chart: {{ include "mdnest.chart" . }}
{{ include "mdnest.selectorLabels" . }}
app.kubernetes.io/version: {{ .Chart.AppVersion | quote }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
{{- with .Values.commonLabels }}
{{ toYaml . }}
{{- end }}
{{- end -}}

{{- define "mdnest.selectorLabels" -}}
app.kubernetes.io/name: {{ include "mdnest.name" . }}
app.kubernetes.io/instance: {{ .Release.Name }}
{{- end -}}

{{/*
Annotations of a Deployment / StatefulSet: commonAnnotations plus the
workload's own `annotations` (which win on the same key). Workload metadata
only, never volumeClaimTemplates (immutable).
Usage: include "mdnest.workloadAnnotations" (dict "root" . "annotations" .Values.backend.annotations)
*/}}
{{- define "mdnest.workloadAnnotations" -}}
{{- with merge (dict) (.annotations | default dict) (.root.Values.commonAnnotations | default dict) -}}
{{- toYaml . -}}
{{- end -}}
{{- end -}}

{{/* Component-scoped names. */}}
{{- define "mdnest.backend.fullname" -}}{{ printf "%s-backend" (include "mdnest.fullname" .) }}{{- end -}}
{{- define "mdnest.backend.headlessName" -}}{{ printf "%s-backend-headless" (include "mdnest.fullname" .) }}{{- end -}}
{{- define "mdnest.frontend.fullname" -}}{{ printf "%s-frontend" (include "mdnest.fullname" .) }}{{- end -}}
{{- define "mdnest.frontend.podsName" -}}{{ printf "%s-frontend-pods" (include "mdnest.fullname" .) }}{{- end -}}
{{- define "mdnest.gitsync.fullname" -}}{{ printf "%s-git-sync" (include "mdnest.fullname" .) }}{{- end -}}
{{- define "mdnest.mcp.fullname" -}}{{ printf "%s-mcp" (include "mdnest.fullname" .) }}{{- end -}}

{{- define "mdnest.serviceAccountName" -}}
{{- if .Values.serviceAccount.create -}}
{{- default (include "mdnest.fullname" .) .Values.serviceAccount.name -}}
{{- else -}}
{{- default "default" .Values.serviceAccount.name -}}
{{- end -}}
{{- end -}}

{{/* Image references (tag falls back to appVersion). */}}
{{- define "mdnest.backend.image" -}}
{{- $tag := default .Chart.AppVersion .Values.image.backend.tag -}}
{{- printf "%s:%s" .Values.image.backend.repository $tag -}}
{{- end -}}
{{- define "mdnest.frontend.image" -}}
{{- $tag := default .Chart.AppVersion .Values.image.frontend.tag -}}
{{- printf "%s:%s" .Values.image.frontend.repository $tag -}}
{{- end -}}
{{- define "mdnest.mcp.image" -}}
{{- $tag := default .Chart.AppVersion .Values.image.mcp.tag -}}
{{- printf "%s:%s" .Values.image.mcp.repository $tag -}}
{{- end -}}
{{- define "mdnest.mcp.secretName" -}}{{ printf "%s-mcp" (include "mdnest.fullname" .) }}{{- end -}}

{{/* Names of chart-managed secrets/configmaps. */}}
{{- define "mdnest.appSecretName" -}}{{ printf "%s-app" (include "mdnest.fullname" .) }}{{- end -}}
{{- define "mdnest.envConfigName" -}}{{ printf "%s-env" (include "mdnest.fullname" .) }}{{- end -}}

{{/* PVC claim names honor existingClaim. */}}
{{- define "mdnest.notesClaimName" -}}
{{- if .Values.persistence.notes.existingClaim -}}{{ .Values.persistence.notes.existingClaim }}{{- else -}}{{ printf "%s-notes" (include "mdnest.fullname" .) }}{{- end -}}
{{- end -}}
{{- define "mdnest.secretsClaimName" -}}
{{- if .Values.persistence.secrets.existingClaim -}}{{ .Values.persistence.secrets.existingClaim }}{{- else -}}{{ printf "%s-secrets" (include "mdnest.fullname" .) }}{{- end -}}
{{- end -}}

{{/* Git-native HA: the git backend scaled past one replica runs a stateless
app tier (reads from Redis) plus a single durability writer, instead of a shared
notes volume. Returns the string "true"/"false". */}}
{{- define "mdnest.gitNativeHA" -}}
{{- and (eq .Values.storage.backend "git") (or (gt (int .Values.backend.replicaCount) 1) .Values.backend.autoscaling.enabled) -}}
{{- end -}}

{{- define "mdnest.writer.fullname" -}}{{ printf "%s-writer" (include "mdnest.fullname" .) }}{{- end -}}
{{- define "mdnest.writer.headlessName" -}}{{ printf "%s-writer-headless" (include "mdnest.fullname" .) }}{{- end -}}

{{/* Shared secret/derived env for every backend workload (StatefulSet, app
Deployment, writer). Emit as a YAML list; callers nindent it under `env:`. The
per-workload MDNEST_ROLE and extraEnv are added by the caller. */}}
{{- define "mdnest.backend.secretEnv" -}}
- name: MDNEST_PASSWORD
  valueFrom:
    secretKeyRef:
      {{- if .Values.auth.existingSecret }}
      name: {{ .Values.auth.existingSecret }}
      key: {{ .Values.auth.secretKeys.password }}
      {{- else }}
      name: {{ include "mdnest.appSecretName" . }}
      key: MDNEST_PASSWORD
      {{- end }}
- name: MDNEST_JWT_SECRET
  valueFrom:
    secretKeyRef:
      {{- if .Values.auth.existingSecret }}
      name: {{ .Values.auth.existingSecret }}
      key: {{ .Values.auth.secretKeys.jwtSecret }}
      {{- else }}
      name: {{ include "mdnest.appSecretName" . }}
      key: MDNEST_JWT_SECRET
      {{- end }}
{{- if eq .Values.auth.mode "multi" }}
- name: POSTGRES_PASSWORD
  valueFrom:
    secretKeyRef:
      {{- if .Values.postgres.existingSecret }}
      name: {{ .Values.postgres.existingSecret }}
      key: {{ .Values.postgres.secretKeys.password }}
      {{- else }}
      name: {{ include "mdnest.appSecretName" . }}
      key: POSTGRES_PASSWORD
      {{- end }}
{{- end }}
{{- if and .Values.collab.enabled .Values.collab.redis.host }}
- name: REDIS_PASSWORD
  valueFrom:
    secretKeyRef:
      name: {{ required "collab.redis.passwordSecret.name is required when collab.redis.host is set" .Values.collab.redis.passwordSecret.name }}
      key: {{ .Values.collab.redis.passwordSecret.key }}
- name: REDIS_URL
  value: {{ printf "%s://%s:$(REDIS_PASSWORD)@%s:%v/%v" (ternary "rediss" "redis" .Values.collab.redis.tls) .Values.collab.redis.username .Values.collab.redis.host .Values.collab.redis.port .Values.collab.redis.database | quote }}
{{- else if and .Values.collab.enabled (or .Values.collab.redis.url .Values.collab.redis.existingSecret) }}
- name: REDIS_URL
  valueFrom:
    secretKeyRef:
      {{- if .Values.collab.redis.existingSecret }}
      name: {{ .Values.collab.redis.existingSecret }}
      key: {{ .Values.collab.redis.secretKeys.url }}
      {{- else }}
      name: {{ include "mdnest.appSecretName" . }}
      key: REDIS_URL
      {{- end }}
{{- end }}
{{- if .Values.sso.enabled }}
- name: SSO_CLIENT_SECRET
  valueFrom:
    secretKeyRef:
      {{- if .Values.sso.existingSecret }}
      name: {{ .Values.sso.existingSecret }}
      key: {{ .Values.sso.secretKeys.clientSecret }}
      {{- else }}
      name: {{ include "mdnest.appSecretName" . }}
      key: SSO_CLIENT_SECRET
      {{- end }}
{{- end }}
{{- end -}}


{{/*
Refuse to render options this release of mdnest cannot honour.

The chart ships inside the application repo, so its values surface must not
outrun the code. Where it does, the failure is silent and expensive: the
backend simply ignores env it does not read, so the deployment comes up
"healthy" while doing the wrong thing (notes written to a `storage.backend` the
code doesn't implement; collaboration state diverging per pod; a Service routing
to a port nothing listens on). These guards convert each of those into an
install-time error naming what is missing.

Delete a guard in the same change that lands the capability behind it.
*/}}
{{/*
The hostname of pages.origin (scheme, port and path removed), for the ingress
rule that sends it to the backend's pages listener.
*/}}
{{- define "mdnest.pagesHost" -}}
{{- (urlParse .Values.pages.origin).host | splitList ":" | first -}}
{{- end -}}

{{- define "mdnest.validateSupported" -}}
{{- if not (has .Values.storage.backend (list "local" "git")) -}}
  {{- fail (printf "mdnest: storage.backend=%q is not a supported backend. Use `local` (notes on the PVC) or `git` (in-process git history; add REDIS_URL for the git-native HA topology)." .Values.storage.backend) -}}
{{- end -}}
{{- if not (has .Values.ui.defaultTheme (list "auto" "dark" "light")) -}}
  {{- fail (printf "mdnest: ui.defaultTheme=%q is not valid. Use `auto` (follow the viewer's OS setting), `dark` or `light`." .Values.ui.defaultTheme) -}}
{{- end -}}
{{- if .Values.pages.enabled -}}
  {{- if eq (include "mdnest.gitNativeHA" .) "true" -}}
    {{- fail "mdnest: pages.enabled is not available with the git-native HA topology (storage.backend=git with more than one replica): page files live on one volume, and the app replicas have none. Use a single replica, or storage.backend=local." -}}
  {{- end -}}
  {{- if not (has .Values.pages.network (list "strict" "open")) -}}
    {{- fail (printf "mdnest: pages.network=%q is not valid. Use `strict` (a page loads only its own files) or `open` (outside scripts and fetches allowed)." .Values.pages.network) -}}
  {{- end -}}
  {{- if .Values.pages.origin -}}
    {{- $p := urlParse .Values.pages.origin -}}
    {{- if or (not (has $p.scheme (list "http" "https"))) (not $p.host) (and $p.path (ne $p.path "/")) -}}
      {{- fail (printf "mdnest: pages.origin=%q must be a bare origin such as https://pages.example.com." .Values.pages.origin) -}}
    {{- end -}}
    {{- if eq (trimSuffix "/" .Values.pages.origin) (trimSuffix "/" .Values.backend.frontendOrigin) -}}
      {{- fail "mdnest: pages.origin must differ from backend.frontendOrigin (another hostname or port). On the same origin a page's script could act as the person viewing it." -}}
    {{- end -}}
  {{- end -}}
{{- end -}}
{{- if and (eq .Values.storage.backend "git") .Values.gitSync.enabled -}}
  {{- fail "mdnest: storage.backend=git maintains git history in-process, and gitSync.enabled runs a sidecar that also commits — the two would fight over the same working tree. Pick one: storage.backend=git (mdnest owns commits) or storage.backend=local + gitSync.enabled (the sidecar owns commits/push)." -}}
{{- end -}}
{{- end -}}

{{/*
Validate the high-availability invariants. Any multi-replica (or autoscaled)
backend deployment MUST have Redis-backed collaboration and ReadWriteMany
storage, otherwise replicas would silently diverge (separate collab state,
separate note files). Fail fast with an actionable message.

The Redis backplane is implemented: validateHA below requires it (and RWX
storage) for any multi-replica deployment, so active/active is coordinated
rather than silently diverging — the failure mode this check exists to prevent.
*/}}
{{/*
Refuse a CLI upgrade that would silently discard a Deployment-era notes volume.

Chart 0.1.0 managed a standalone `<release>-notes` PVC. This chart runs the
backend as a StatefulSet with per-pod volumeClaimTemplates, so that PVC is no
longer in the release manifest and `helm upgrade` deletes it — taking the notes
with it — while the StatefulSet provisions a fresh empty volume.

`lookup` only returns data on a live cluster call (`helm install`/`upgrade`), so
this is a no-op under `helm template` and therefore for GitOps renderers. That
is a deliberate belt-and-suspenders: it cannot cover every path, but it does
cover the one path an existing 0.1.0 install upgrades through. The values.yaml
note and NOTES.txt hint carry the same instruction for the render-only path.
*/}}
{{- define "mdnest.validateUpgrade" -}}
{{- if not .Values.persistence.notes.existingClaim -}}
  {{- $legacy := printf "%s-notes" (include "mdnest.fullname" .) -}}
  {{- if (lookup "v1" "PersistentVolumeClaim" .Release.Namespace $legacy) -}}
    {{- fail (printf "mdnest: PVC %q already exists in namespace %q — it is the Deployment-era (chart 0.1.0) notes volume. This chart runs the backend as a StatefulSet with per-pod volumes, so upgrading now would delete %q and start from an empty volume, losing those notes. To adopt it, set:\n\n    persistence.notes.existingClaim: %s\n\nIf you intend to start from empty storage instead, delete the PVC first." $legacy .Release.Namespace $legacy $legacy) -}}
  {{- end -}}
{{- end -}}
{{- end -}}

{{- define "mdnest.validateHA" -}}
{{- $ha := or (gt (int .Values.backend.replicaCount) 1) .Values.backend.autoscaling.enabled -}}
{{- if $ha -}}
  {{- if ne .Values.auth.mode "multi" -}}
    {{- fail "mdnest: running multiple backend replicas requires auth.mode=multi (external PostgreSQL). See values.yaml 'Deployment model'." -}}
  {{- end -}}
  {{- if not .Values.collab.enabled -}}
    {{- fail "mdnest: running multiple backend replicas requires collab.enabled=true so live collaboration is coordinated across pods." -}}
  {{- end -}}
  {{- $redisUrl := or .Values.collab.redis.url .Values.collab.redis.existingSecret .Values.collab.redis.host -}}
  {{- if not $redisUrl -}}
    {{- fail "mdnest: running multiple backend replicas requires an external Redis (collab.redis.url, collab.redis.existingSecret, or collab.redis.host) for the presence/event backplane." -}}
  {{- end -}}
  {{- if and (ne .Values.storage.backend "git") (not .Values.persistence.notes.existingClaim) -}}
    {{- fail "mdnest: running multiple backend replicas requires a shared notes volume — set persistence.notes.existingClaim to a ReadWriteMany PVC all pods share (or use storage.backend=git for the git-native topology). The per-pod volumeClaimTemplate would give each replica its own notes and they would diverge." -}}
  {{- end -}}
{{- end -}}
{{- end -}}
