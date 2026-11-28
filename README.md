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

## Projector display

`/` is the projector board (`public/index.html`, `display.js`, `display.css`). It polls the public `GET /api/board` every 3 seconds. That endpoint is built by `leaderboard.js`, the single source of truth for visibility and ranking, so scores for hidden rounds are never sent to the browser.

Admins control the projector from **Projector control** in `/crew`:

- **Display mode**: Live scoreboard or Standings. A local switch on the projector (keys `L` / `S`) lasts until the admin changes the mode again.
- **Score reveal per round**: hidden rounds appear as *classified*. Revealing can play a synchronized 3-2-1 countdown.
- **Rankings published**: ranks are computed from revealed scores only. Teams with nothing revealed are listed unranked, never as zero. Equal totals share a rank (1, 1, 3) and are ordered by team number.
- **Animations**, **current round**, and **Announce champion** (requires published rankings).
- **Round timer**: set a duration per round, then start, pause, resume, adjust by ±1 minute, reset or hide it. In the final minute the projector shows a countdown strip and plays synthesized countdown music. In the last 10 seconds it switches to a full-screen countdown. Browsers block audio until someone interacts with the page, so click **Enable sound** on the projector once.

All settings are stored in the existing `config` table, so no migration is needed. Before the reveal setting is first changed, every round counts as revealed, which matches the earlier behaviour.

## Tests

```sh
pnpm test
```
