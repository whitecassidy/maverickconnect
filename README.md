# Maverick Connect IQ Leaderboard

A projector-ready event scoreboard and coordinator console built with Next.js. The API runs as Vercel Route Handlers, event data is stored in Neon Postgres, and clients refresh the live board with lightweight polling.

## Local development

Requires Node.js 20.9 or newer.

```sh
pnpm install
pnpm dev
```

Open `/` for the display and `/crew` for coordinator access. The Neon integration supplies `DATABASE_URL`. Local preview uses the default admin PIN `9999` and `e.karthickraja2004@gmail.com`; configure secure values before deployment.

## Vercel deployment

Connect the project to Vercel and attach its Neon integration so `DATABASE_URL` is available to the app. Add `ADMIN_PIN` (6–64 characters) and `ADMIN_EMAIL` in the project’s Vercel environment variables for Production and Preview, then redeploy. Production deliberately does not fall back to a public default admin PIN. Coordinator accounts and scores are persisted in Neon and are shared across deployments.

The existing coordinator roster and event configuration have been copied from the local SQLite database into Neon. The SQLite database file is retained locally as a backup and is no longer used by the app.

## Coordinator access

Admins sign in with the configured email and PIN. Add coordinators, assign teams, and set each coordinator’s personal PIN from the coordinator console. Coordinators can enter scores only for teams assigned to their account. The display and coordinator console refresh data every five seconds; no separate API service or server-sent-events connection is required.

## Tests

```sh
pnpm test
```
