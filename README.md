# Benemetrics

**Know when your software breaks, and why.** Benemetrics is a self-hosted
alternative to Sentry. It collects the errors, slowdowns and user sessions of
your apps in one place, watches what your AI agents and LLM calls cost and how
well they answer, alerts your team, and lets you roll out features safely, all
on servers you control.

It speaks the Sentry protocol, so if you already use a Sentry SDK you only
change one line: the address it reports to.

## See it

Every project lists its apps, how many issues are open and how healthy each
release is.

![A project with four apps, their open issues and crash-free rates](docs/screenshots/project.png)

Errors are grouped into issues. Open one for the stack trace, who it affected
and the session replay.

![An issue with its stack trace mapped to the source code](docs/screenshots/issues.png)

Slow pages and failing requests, per transaction, with web vitals on top.

![Web vitals and the slowest transactions of an app](docs/screenshots/performance.png)

Alert rules say when to speak up and who to tell.

![The new alert rule form](docs/screenshots/alerts.png)

## What's included

### Errors

Repeated crashes are grouped into one **issue**, with the stack trace mapped
back to your real source code through uploaded source maps. Mark an issue
resolved and it reopens if it happens again. New issues appear live.

### Performance

Transaction timings, failure rates, web vitals and your own measurements,
shown as metric cards you can edit per app. Services can push Prometheus
metrics, and OpenTelemetry (OTLP) traces and metrics are accepted.

### Session replay and logs

Watch a recording of what a user did in the browser. Service apps send logs
that you read next to their errors.

### Releases

Every version your apps report appears on a Releases tab, with its crash-free
sessions and the issues it introduced or brought back.

### AI and LLM observability

An app of the **AI** kind receives OpenTelemetry traces (OTLP over HTTP or
gRPC) that follow the GenAI conventions. Each model call, tool call and agent
step is stored with its model, tokens, latency, cost and error, priced from the
public [models.dev](https://models.dev) catalog. You get cost and token charts,
a list of calls, a trace page that shows every step of an agent run, and a
Releases tab that compares calls, cost, errors, latency and scores per
version. Failed calls become issues.

People, your code or a judge model can score a call, and anyone with write
access can rate it with a thumb and a comment from the trace page. Feature
flags show how each variant performs on cost, latency and scores.

Prompts are never stored with the trace by default. An administrator picks
what is kept: nothing, content with the patterns you list redacted, or
everything. More in [LLM observability](docs/features/llm-observability.md).

### Alerts

Rules belong to an app and say when to speak up:

- **A new issue** appears.
- **An issue comes back** after being resolved.
- **A number crosses a threshold** within a time window: events, errors, fatal
  errors, new issues, or a latency percentile such as the 95th.

Each rule has a severity (info, warning or critical) and notifies the channels
you choose, or every channel of the project if you choose none. A threshold
rule is silent for an hour after it fires, so a bad spell does not flood you.
Channels are set up once per project: email, Slack, Microsoft Teams,
PagerDuty, Opsgenie, VictorOps, Rocket.Chat or a webhook.

### Feature flags and experiments

Boolean, text, number or JSON flags, served to your apps through the open
[OpenFeature](https://openfeature.dev) protocol. Define an audience with
reusable segments, split traffic between variants by weight, and read the
results page to see which variant performs better. A winning variant can be
promoted.

### Teams and access

Projects group your apps. Grant people, or whole groups from your company
login, read or write access to each one. Administrators see everything.

### Running it

Data retention settings, a log of background jobs, notifications for events
that could not be processed, and a Helm chart for Kubernetes.

## Try it

You need [Docker](https://docs.docker.com/get-docker/) with Compose.

```
docker compose up -d
```

Then open <http://localhost:31337>.

Benemetrics has no passwords of its own: people sign in through your company
login (any OpenID Connect provider, such as Keycloak, Okta, Google or
Microsoft Entra). The command above also starts a demo login service on
<http://localhost:8080> with one test user, `sso@example.com`, password
`sentry`. Tell Benemetrics which login to trust when you start it:

| Setting                    | What it is                                                      |
| -------------------------- | --------------------------------------------------------------- |
| `OIDC_ISSUER`              | The address of your login provider                              |
| `OIDC_CLIENT_ID`           | The name this app is registered under there                     |
| `OIDC_ADMIN_GROUP`         | The group whose members are administrators                      |
| `OIDC_ALLOW_INSECURE_HTTP` | `true` only for a test login without HTTPS, never in production |
| `SECRETS_ENCRYPTION_KEY`   | Encrypts stored integration keys; `openssl rand -base64 32`      |

The login address has to be reachable from your browser and from inside
Docker, so `localhost` will not work for it. Use your machine's network address.

The included passwords are for trying things out only. Do not expose this setup
to the internet.

## Start collecting data

1. Sign in as an administrator and create a **project**, then an **app** in it
   (a website, a backend service, a mobile app or an AI agent).
2. Copy the app's **DSN**, the address it reports to.
3. Put it in your Sentry SDK:

```js
Sentry.init({ dsn: "<your app's DSN>" });
```

Errors, performance data and replays start appearing in the app.

For a website, also list the sites it runs on under **Allowed origins** in the
app's settings. Browsers are only accepted from those addresses, and a new app
allows none. More in [Apps](docs/features/apps.md).

For an AI app, point your OpenTelemetry exporter at the server instead and send
the app's key; until the first call arrives, the app's **Performance** tab prints
the exact settings. More in
[LLM observability](docs/features/llm-observability.md).

## Run it for real

Install it on Kubernetes with the Helm chart:

```
helm install benemetrics oci://ghcr.io/benemetrics/charts/benemetrics \
  --set oidc.issuer=https://idp.example.com/realms/benemetrics \
  --set oidc.clientId=benemetrics
```

Secrets, upgrades, network rules and the rest are in the
[deployment guide](docs/features/deployment.md).

## Learn more

Each feature has a plain description of what it does, and what it does not do:

[Apps](docs/features/apps.md) ·
[Projects and access](docs/features/projects.md) ·
[Releases](docs/features/releases.md) ·
[LLM observability](docs/features/llm-observability.md) ·
[Performance metrics](docs/features/performance-metrics.md) ·
[Feature flags](docs/features/feature-flags.md) ·
[Deployment](docs/features/deployment.md)

Want to work on Benemetrics itself? See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

[MIT](LICENSE)
