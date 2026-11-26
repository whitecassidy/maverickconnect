const express = require('express')
const path = require('node:path')
const { randomBytes, scryptSync, timingSafeEqual } = require('node:crypto')
const db = require('./db')
const { DEFAULT_SCORE_FORMATS, calculateScore, validateScore, normalizeScoreFormat } = require('./scoring')
const { parseCsv } = require('./csv')

const app = express()
const PORT = Number(process.env.PORT || 3001)
const ADMIN_PIN = process.env.ADMIN_PIN || '9999'
const ADMIN_EMAIL = (process.env.ADMIN_EMAIL || 'e.karthickraja2004@gmail.com').toLowerCase()
const attempts = new Map()
const clients = new Set()

app.use((req, res, next) => {
  res.set({
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'Strict-Transport-Security': 'max-age=63072000',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
    'X-Frame-Options': 'SAMEORIGIN',
  })
  next()
})
app.use(express.json({ limit: '1mb' }))
app.use(express.static(path.join(__dirname, 'public')))

const sendError = (res, status, error) => res.status(status).json({ error })
const currentFormats = () => {
  const value = db.prepare("SELECT value FROM config WHERE key='scoreFormats'").get()?.value
  try {
    return value ? JSON.parse(value) : DEFAULT_SCORE_FORMATS
  } catch {
    return DEFAULT_SCORE_FORMATS
  }
}
function hashCoordinatorPin(pin) {
  const salt = randomBytes(16).toString('hex')
  return `${salt}:${scryptSync(pin, salt, 64).toString('hex')}`
}
function verifyCoordinatorPin(pin, storedHash) {
  if (pin.length < 6 || pin.length > 64) return false
  const [salt, expectedHex] = String(storedHash || '').split(':')
  if (!salt || !/^[a-f0-9]{128}$/i.test(expectedHex || '')) return false
  const expected = Buffer.from(expectedHex, 'hex')
  const actual = scryptSync(pin, salt, expected.length)
  return expected.length === actual.length && timingSafeEqual(expected, actual)
}
function coordinatorTeamIds(name) {
  return db.prepare('SELECT team_id FROM coordinator_teams WHERE coordinator=? ORDER BY team_id').all(name).map((row) => row.team_id)
}
function recordAuthFailure(req) {
  const attempt = attempts.get(req.ip) || { count: 0, until: 0 }
  attempt.count += 1
  if (attempt.count >= 5) {
    attempt.count = 0
    attempt.until = Date.now() + 60000
  }
  attempts.set(req.ip, attempt)
}
function requestIdentity(req) {
  if (req.authenticatedUser) return req.authenticatedUser
  const blocked = attempts.get(req.ip)
  if (blocked?.until > Date.now()) return null
  const pin = req.get('x-pin')
  if (!pin) return null
  if (pin === ADMIN_PIN) {
    attempts.delete(req.ip)
    return (req.authenticatedUser = { role: 'admin' })
  }
  const name = req.get('x-coordinator')
  const coordinator = name ? db.prepare('SELECT name,pin_hash FROM coordinators WHERE name=?').get(name) : null
  if (!coordinator || !verifyCoordinatorPin(pin, coordinator.pin_hash)) {
    recordAuthFailure(req)
    return null
  }
  attempts.delete(req.ip)
  return (req.authenticatedUser = { role: 'coordinator', name: coordinator.name, teams: coordinatorTeamIds(coordinator.name) })
}
function auth(req, res, adminOnly = false) {
  const blocked = attempts.get(req.ip)
  if (blocked?.until > Date.now()) {
    sendError(res, 429, 'Too many attempts. Try again in one minute.')
    return false
  }
  const identity = requestIdentity(req)
  if (!identity || (adminOnly && identity.role !== 'admin')) {
    sendError(res, identity ? 403 : 401, adminOnly ? 'Admin access required.' : 'Coordinator sign-in required.')
    return false
  }
  req.authenticatedUser = identity
  return true
}
function allowAssignedTeam(req, res, team) {
  if (req.authenticatedUser?.role === 'admin' || req.authenticatedUser?.teams.includes(team)) return true
  sendError(res, 403, 'This team is not assigned to your coordinator account.')
  return false
}
function broadcast() {
  for (const client of clients) client.write('event: change\ndata: {}\n\n')
}

app.get('/api/state', (req, res) => {
  const teams = Number(db.prepare("SELECT value FROM config WHERE key='teams'").get()?.value || 30)
  const ranked = db.prepare("SELECT value FROM config WHERE key='ranked'").get()?.value === 'true'
  const identity = req.get('x-pin') ? requestIdentity(req) : null
  if (req.get('x-pin') && !identity) return sendError(res, attempts.get(req.ip)?.until > Date.now() ? 429 : 401, attempts.get(req.ip)?.until > Date.now() ? 'Too many attempts. Try again in one minute.' : 'Coordinator sign-in required.')

  const allTeamIds = Array.from({ length: teams }, (_, index) => index + 1)
  const visibleTeams = identity?.role === 'coordinator' ? identity.teams : allTeamIds
  const visibleSet = new Set(visibleTeams)
  const allNames = Object.fromEntries(db.prepare('SELECT id,name FROM teams').all().map((row) => [row.id, row.name]))
  const names = Object.fromEntries(Object.entries(allNames).filter(([id]) => visibleSet.has(Number(id))))
  const scores = db.prepare('SELECT team,game,score,detail,by,at FROM scores WHERE team <= ? ORDER BY at DESC').all(teams)
    .filter((row) => visibleSet.has(row.team))
    .map((row) => ({ ...row, detail: JSON.parse(row.detail || '{}') }))
  const latestScore = scores[0]
  const latest = latestScore ? { team: latestScore.team, game: latestScore.game, score: latestScore.score, by: latestScore.by, at: latestScore.at } : null
  const coordinators = identity
    ? identity.role === 'admin'
      ? db.prepare('SELECT name FROM coordinators ORDER BY name').all().map((row) => row.name)
      : [identity.name]
    : []
  const coordinatorRoster = identity?.role === 'admin'
    ? db.prepare('SELECT name,pin_hash FROM coordinators ORDER BY name').all().map((row) => ({
      name: row.name,
      hasPin: Boolean(row.pin_hash),
      teams: coordinatorTeamIds(row.name),
    }))
    : []

  res.json({ teams, teamIds: visibleTeams, ranked, names, scores, latest, now: Date.now(), coordinators, coordinatorRoster, scoreFormats: currentFormats() })
})

app.get('/api/stream', (req, res) => {
  res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' })
  res.flushHeaders()
  clients.add(res)
  res.write('event: change\ndata: {}\n\n')
  const heartbeat = setInterval(() => res.write(': heartbeat\n\n'), 25000)
  req.on('close', () => {
    clearInterval(heartbeat)
    clients.delete(res)
  })
})

app.get('/api/coordinator-options', (_req, res) => {
  const coordinators = db.prepare(`SELECT c.name FROM coordinators c
    WHERE c.pin_hash != '' AND EXISTS (SELECT 1 FROM coordinator_teams ct WHERE ct.coordinator=c.name)
    ORDER BY c.name`).all().map((row) => row.name)
  res.json({ coordinators })
})

app.post('/api/login', (req, res) => {
  const ip = req.ip
  const state = attempts.get(ip) || { count: 0, until: 0 }
  if (Date.now() < state.until) return sendError(res, 429, 'Too many attempts. Try again in one minute.')

  const pin = String(req.body?.pin || '')
  if (pin === ADMIN_PIN) {
    if (String(req.body?.email || '').toLowerCase() !== ADMIN_EMAIL) return sendError(res, 401, 'Use the administrator email assigned to this event.')
    attempts.delete(ip)
    return res.json({ role: 'admin' })
  }

  const name = String(req.body?.coordinator || '').trim()
  const coordinator = db.prepare('SELECT name,pin_hash FROM coordinators WHERE name=?').get(name)
  if (coordinator?.pin_hash && verifyCoordinatorPin(pin, coordinator.pin_hash) && coordinatorTeamIds(coordinator.name).length) {
    attempts.delete(ip)
    return res.json({ role: 'coordinator', coordinator: coordinator.name })
  }

  state.count += 1
  if (state.count >= 5) {
    state.count = 0
    state.until = Date.now() + 60000
  }
  attempts.set(ip, state)
  return sendError(res, 401, 'Coordinator name or personal PIN did not match, or no teams are assigned.')
})

app.put('/api/scores/:team/:game', (req, res) => {
  if (!auth(req, res)) return
  const team = Number(req.params.team)
  const game = Number(req.params.game)
  const { detail = {}, by } = req.body || {}
  const count = Number(db.prepare("SELECT value FROM config WHERE key='teams'").get()?.value || 30)
  const formats = currentFormats()
  if (!Number.isInteger(team) || team < 1 || team > count || ![1, 2, 3].includes(game)) return sendError(res, 400, 'Invalid team or round.')
  if (!allowAssignedTeam(req, res, team)) return

  if (req.body?.score === null || req.body?.score === '') {
    db.prepare('DELETE FROM scores WHERE team=? AND game=?').run(team, game)
    broadcast()
    return res.json({ ok: true })
  }

  const score = calculateScore(game, detail, formats)
  if (!validateScore(game, score, detail, formats)) return sendError(res, 400, 'Enter a valid score for every evaluation category.')
  db.prepare('INSERT INTO scores(team,game,score,detail,by,at) VALUES(?,?,?,?,?,?) ON CONFLICT(team,game) DO UPDATE SET score=excluded.score,detail=excluded.detail,by=excluded.by,at=excluded.at')
    .run(team, game, score, JSON.stringify(detail), req.authenticatedUser.role === 'coordinator' ? req.authenticatedUser.name : String(by || 'Admin').trim().slice(0, 80), Date.now())
  broadcast()
  res.json({ ok: true, score })
})

app.delete('/api/scores/:team/:game', (req, res) => {
  if (!auth(req, res)) return
  const team = Number(req.params.team)
  const game = Number(req.params.game)
  const count = Number(db.prepare("SELECT value FROM config WHERE key='teams'").get()?.value || 30)
  if (!Number.isInteger(team) || team < 1 || team > count || ![1, 2, 3].includes(game)) return sendError(res, 400, 'Invalid team or round.')
  if (!allowAssignedTeam(req, res, team)) return
  db.prepare('DELETE FROM scores WHERE team=? AND game=?').run(team, game)
  broadcast()
  res.json({ ok: true })
})

app.post('/api/scores/bulk', (req, res) => {
  if (!auth(req, res)) return
  const { game, rows, by } = req.body || {}
  const formats = currentFormats()
  const format = formats[3]
  if (game !== 3 || !Array.isArray(rows) || format.length !== 1) return sendError(res, 400, 'CSV score upload requires a single-category Find the Imposter format.')

  const count = Number(db.prepare("SELECT value FROM config WHERE key='teams'").get()?.value || 30)
  const entries = rows.map((row) => ({ team: Number(row.team), score: Number(row.score) }))
  if (entries.some((row) => !Number.isInteger(row.team) || row.team < 1 || row.team > count || !validateScore(3, row.score, { criteria: { [format[0].id]: row.score } }, formats))) {
    return sendError(res, 400, 'One or more CSV rows are invalid.')
  }
  if (req.authenticatedUser.role === 'coordinator' && entries.some((row) => !req.authenticatedUser.teams.includes(row.team))) {
    return sendError(res, 403, 'CSV includes teams not assigned to your coordinator account.')
  }

  const upsert = db.prepare('INSERT INTO scores(team,game,score,detail,by,at) VALUES(?,3,?,?,?,?) ON CONFLICT(team,game) DO UPDATE SET score=excluded.score,detail=excluded.detail,by=excluded.by,at=excluded.at')
  const transaction = db.transaction((items) => items.forEach((row) => upsert.run(
    row.team,
    row.score,
    JSON.stringify({ criteria: { [format[0].id]: row.score } }),
    `${req.authenticatedUser.role === 'coordinator' ? req.authenticatedUser.name : String(by || 'Admin').trim().slice(0, 80)} (CSV)`,
    Date.now(),
  )))
  transaction(entries)
  broadcast()
  res.json({ ok: true, updated: entries.length })
})

app.post('/api/csv/preview', (req, res) => {
  if (!auth(req, res)) return
  const state = app.locals.state()
  const rows = parseCsv(String(req.body?.csv || ''), state)
  if (req.authenticatedUser.role === 'coordinator') {
    const assigned = new Set(req.authenticatedUser.teams)
    const denied = rows.rows.filter((row) => !assigned.has(row.team))
    rows.rows = rows.rows.filter((row) => assigned.has(row.team))
    rows.skipped.push(...denied.map((row) => ({ row: `Team ${row.team}`, reason: 'Team is not assigned to your coordinator account' })))
  }
  res.json(rows)
})

app.put('/api/score-formats/:game', (req, res) => {
  if (!auth(req, res, true)) return
  const game = Number(req.params.game)
  if (![1, 2, 3].includes(game)) return sendError(res, 400, 'Choose a valid round.')
  const criteria = normalizeScoreFormat(req.body?.criteria)
  if (!criteria) return sendError(res, 400, 'Add 1–8 criteria with valid names and maximum points totaling exactly 100.')

  const formats = currentFormats()
  const previous = formats[game] || DEFAULT_SCORE_FORMATS[game]
  const changed = JSON.stringify(previous) !== JSON.stringify(criteria)
  let cleared = 0
  if (changed) {
    cleared = db.prepare('DELETE FROM scores WHERE game=?').run(game).changes
    formats[game] = criteria
    db.prepare("UPDATE config SET value=? WHERE key='scoreFormats'").run(JSON.stringify(formats))
    broadcast()
  }
  res.json({ ok: true, changed, cleared, criteria })
})

app.put('/api/teams/:id', (req, res) => {
  if (!auth(req, res, true)) return
  const id = Number(req.params.id)
  const name = String(req.body?.name || '').trim().slice(0, 50)
  if (!Number.isInteger(id) || id < 1 || id > 100 || !name) return sendError(res, 400, 'Enter a team name.')
  db.prepare('INSERT INTO teams(id,name) VALUES(?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name').run(id, name)
  broadcast()
  res.json({ ok: true })
})

app.put('/api/config', (req, res) => {
  if (!auth(req, res, true)) return
  const { teams, ranked } = req.body || {}
  if (teams !== undefined) {
    if (!Number.isInteger(teams) || teams < 1 || teams > 100) return sendError(res, 400, 'Team count must be 1–100.')
    db.prepare("UPDATE config SET value=? WHERE key='teams'").run(String(teams))
    db.prepare('DELETE FROM coordinator_teams WHERE team_id > ?').run(teams)
  }
  if (ranked !== undefined) db.prepare("UPDATE config SET value=? WHERE key='ranked'").run(ranked ? 'true' : 'false')
  broadcast()
  res.json({ ok: true })
})

app.post('/api/coordinators', (req, res) => {
  if (!auth(req, res, true)) return
  const name = String(req.body?.name || '').trim().slice(0, 60)
  const pin = String(req.body?.pin || '').trim()
  if (!name) return sendError(res, 400, 'Enter a coordinator name.')
  if (pin.length < 6 || pin.length > 64) return sendError(res, 400, 'Coordinator PINs must be 6–64 characters.')
  if (pin === ADMIN_PIN) return sendError(res, 400, 'Choose a coordinator PIN different from the administrator PIN.')
  try {
    db.prepare('INSERT INTO coordinators(name,pin_hash) VALUES(?,?)').run(name, hashCoordinatorPin(pin))
    broadcast()
    res.json({ ok: true })
  } catch {
    return sendError(res, 409, 'That coordinator is already on the crew roster.')
  }
})

app.patch('/api/coordinators/:name', (req, res) => {
  if (!auth(req, res, true)) return
  const name = String(req.params.name || '')
  const coordinator = db.prepare('SELECT name FROM coordinators WHERE name=?').get(name)
  if (!coordinator) return sendError(res, 404, 'Coordinator not found.')

  const pin = req.body?.pin === undefined ? '' : String(req.body.pin).trim()
  if (pin && (pin.length < 6 || pin.length > 64)) return sendError(res, 400, 'Coordinator PINs must be 6–64 characters.')
  if (pin && pin === ADMIN_PIN) return sendError(res, 400, 'Choose a coordinator PIN different from the administrator PIN.')
  let teams
  if (req.body?.teams !== undefined) {
    const count = Number(db.prepare("SELECT value FROM config WHERE key='teams'").get()?.value || 30)
    if (!Array.isArray(req.body.teams)) return sendError(res, 400, 'Choose valid assigned teams.')
    teams = [...new Set(req.body.teams.map(Number))]
    if (teams.some((team) => !Number.isInteger(team) || team < 1 || team > count)) return sendError(res, 400, 'Choose valid assigned teams.')
  }

  const update = db.transaction(() => {
    if (pin) db.prepare('UPDATE coordinators SET pin_hash=? WHERE name=?').run(hashCoordinatorPin(pin), name)
    if (teams) {
      db.prepare('DELETE FROM coordinator_teams WHERE coordinator=?').run(name)
      const addTeam = db.prepare('INSERT INTO coordinator_teams(coordinator,team_id) VALUES(?,?)')
      teams.forEach((team) => addTeam.run(name, team))
    }
  })
  update()
  broadcast()
  res.json({ ok: true })
})

app.delete('/api/coordinators/:name', (req, res) => {
  if (!auth(req, res, true)) return
  const name = String(req.params.name || '')
  const remove = db.transaction(() => {
    db.prepare('DELETE FROM coordinator_teams WHERE coordinator=?').run(name)
    db.prepare('DELETE FROM coordinators WHERE name=?').run(name)
  })
  remove()
  broadcast()
  res.json({ ok: true })
})

app.locals.state = () => ({
  teams: Number(db.prepare("SELECT value FROM config WHERE key='teams'").get()?.value || 30),
  names: Object.fromEntries(db.prepare('SELECT id,name FROM teams').all().map((row) => [row.id, row.name])),
})
app.get('/crew', (_req, res) => res.sendFile(path.join(__dirname, 'public', 'crew.html')))
app.get('/', (_req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')))
app.listen(PORT, '0.0.0.0', () => console.log(`Maverick Connect IQ listening on ${PORT}`))
