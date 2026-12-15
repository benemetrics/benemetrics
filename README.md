# Benemetrics

**Know when your software breaks, and why.** Benemetrics is a self-hosted
alternative to Sentry. It collects the errors, slowdowns and user sessions of
your apps in one place, alerts your team, and lets you roll out features
safely, all on servers you control.

It speaks the Sentry protocol, so if you already use a Sentry SDK you only
change one line: the address it reports to.

## What you get

- **Errors, grouped.** Repeated crashes become one issue, with the stack trace
  pointing at your real source code, not minified bundles.
- **Performance.** See how long pages and requests take, and which releases got
  slower. Services can also be scraped for Prometheus metrics.
- **Session replay.** Watch what a user did before the error happened.
- **Logs.** Search the logs of your backend services next to their errors.
- **Alerts.** Get told by email, Slack, Microsoft Teams, PagerDuty, Opsgenie,
  VictorOps, Rocket.Chat or any webhook when something crosses a threshold.
- **Feature flags and experiments.** Turn features on for some users, split
  traffic between variants and see which one wins.
- **Teams and access.** Group apps into projects and decide who can read or
  change each one, using the groups from your company login.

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

The login address has to be reachable from your browser and from inside
Docker, so `localhost` will not work for it. Use your machine's network address.

The included passwords are for trying things out only. Do not expose this setup
to the internet.

## Start collecting data

1. Sign in as an administrator and create a **project**, then an **app** in it
   (a website, a backend service or a mobile app).
2. Copy the app's **DSN**, the address it reports to.
3. Put it in your Sentry SDK:

```js
Sentry.init({ dsn: "<your app's DSN>" });
```

Errors, performance data and replays start appearing in the app.

For a website, also list the sites it runs on under **Allowed origins** in the
app's settings. Browsers are only accepted from those addresses, and a new app
allows none. More in [Apps](docs/features/apps.md).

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
[Performance metrics](docs/features/performance-metrics.md) ·
[Feature flags](docs/features/feature-flags.md) ·
[Deployment](docs/features/deployment.md)

Want to work on Benemetrics itself? See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

[MIT](LICENSE)
