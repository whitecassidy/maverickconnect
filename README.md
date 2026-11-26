# Fieldnotes Live Leaderboard

A live event scoreboard and crew console built with Node.js, Express and SQLite. Scores persist in `data.db`; browsers receive updates over Server-Sent Events.

## Start

Requires Node.js 20 or newer.

```sh
npm install
CREW_PIN=1234 ADMIN_PIN=9999 ADMIN_EMAIL=e.karthickraja2004@gmail.com node server.js
```

Open `http://localhost:3000` for the public display and `http://localhost:3000/crew` for coordinator access. The coordinator PIN is shared; the admin uses `ADMIN_PIN` and the configured `ADMIN_EMAIL`. Change both PINs before running a real event. The default PINs are for local preview only.

For local Wi-Fi, find your laptop's private IPv4 address in network settings (or with `ipconfig` on Windows, `ip addr` on Linux, or `ifconfig` on macOS). Other devices on the same network can open `http://<laptop-ip>:3000`. Allow incoming connections to port 3000 in the host firewall.

## Crew

Crew members sign in with `CREW_PIN`; score rows are independently keyed by team and round. Admins sign in with the exact `ADMIN_EMAIL` plus `ADMIN_PIN` to edit team count, reveal/hide rankings, and add/remove coordinator roster names. Coordinator roster entries are an event roster, while coordinators share the event crew PIN. Use HTTPS when hosting outside a trusted local network.

## Deploy

The service listens on `0.0.0.0` and honors the `PORT` environment variable. Deploy on a persistent-disk Node host such as Railway or Render; mount persistent storage and set `DB_FILE` to a path on that disk so the SQLite file survives redeploys. Configure `CREW_PIN`, `ADMIN_PIN`, and `ADMIN_EMAIL` as deployment environment variables. SQLite on ephemeral serverless storage is not durable.

## Reset

Stop the server, remove `data.db` (and its `data.db-shm` / `data.db-wal` companions if present), then start it again. It will create a fresh database with 30 teams and hidden rankings. A starter template is not supplied with real team scores; enter scores from the crew console or upload CSV.

## Tests

```sh
npm test
```

## Manual check

1. Open the display and `/crew` in two browser windows. Sign in on the crew window.
2. Enter a crew name, save a round score, and confirm it appears in the public display within a second.
3. Sign in as admin with the configured email and PIN; toggle rankings, then change the team count.
4. Add a coordinator roster name and remove it again.
5. Upload a CSV with a header, valid teams, an unknown team, and an invalid score; inspect preview skips, apply, and check the display.
6. Re-edit an existing score and use Clear score to return it to Pending.
