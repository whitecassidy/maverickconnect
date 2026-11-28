import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto'
import { and, asc, desc, eq, lte, sql } from 'drizzle-orm'
import { NextResponse } from 'next/server'
import { calculateScore, DEFAULT_SCORE_FORMATS, normalizeScoreFormat, validateScore } from '@/scoring'
import { parseCsv } from '@/csv'
import { buildBoard, DISPLAY_MODES, normalizeRounds, parseSettings, ROUNDS } from '@/leaderboard'
import { db } from '@/lib/db'
import { config, coordinatorTeams, coordinators, scores, teams } from '@/lib/db/schema'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

type Identity = { role: 'admin' } | { role: 'coordinator'; name: string; teams: number[] }
type Attempt = { count: number; until: number }
type ScoreCriterion = { id: string; label: string; max: number }
type ScoreFormats = typeof DEFAULT_SCORE_FORMATS & Record<number, ScoreCriterion[]>
type RouteContext = { params: Promise<{ path: string[] }> }

const attempts = new Map<string, Attempt>()
const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } })
const error = (message: string, status: number) => json({ error: message }, status)
const getBody = async (request: Request) => request.json().catch(() => ({})) as Promise<Record<string, any>>
const requestIp = (request: Request) => request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || 'unknown'
const adminPin = () => process.env.ADMIN_PIN || (process.env.NODE_ENV === 'production' ? '' : '9999')
const adminEmail = () => (process.env.ADMIN_EMAIL || (process.env.NODE_ENV === 'production' ? '' : 'e.karthickraja2004@gmail.com')).toLowerCase()

async function getConfig(key: string, fallback: string) {
  const [row] = await db.select({ value: config.value }).from(config).where(eq(config.key, key)).limit(1)
  return row?.value ?? fallback
}

async function getAllConfig(): Promise<Record<string, string>> {
  const rows = await db.select().from(config)
  return Object.fromEntries(rows.map((row) => [row.key, row.value]))
}

async function setConfig(key: string, value: string) {
  await db.insert(config).values({ key, value }).onConflictDoUpdate({ target: config.key, set: { value } })
}

const DEFAULT_TIMER_SECONDS: Record<number, number> = { 1: 600, 2: 600, 3: 600 }
type TimerState = { round: number; duration: number; running: boolean; endsAt: number | null; remaining: number; sound: boolean }

function parseTimerDurations(value: string | undefined): Record<number, number> {
  try {
    const parsed = JSON.parse(value || '{}')
    return Object.fromEntries(ROUNDS.map((round: number) => {
      const seconds = Number(parsed[round])
      return [round, Number.isInteger(seconds) && seconds >= 10 && seconds <= 7200 ? seconds : DEFAULT_TIMER_SECONDS[round]]
    }))
  } catch {
    return { ...DEFAULT_TIMER_SECONDS }
  }
}

function parseTimer(value: string | undefined): TimerState | null {
  try {
    const timer = JSON.parse(value || 'null')
    if (!timer || !ROUNDS.includes(Number(timer.round))) return null
    return {
      round: Number(timer.round),
      duration: Number(timer.duration) || 0,
      running: Boolean(timer.running),
      endsAt: timer.endsAt ? Number(timer.endsAt) : null,
      remaining: Math.max(0, Number(timer.remaining) || 0),
      sound: timer.sound !== false,
    }
  } catch {
    return null
  }
}

async function getBoard() {
  const [configMap, teamCount, teamRows, scoreRows, formats] = await Promise.all([
    getAllConfig(),
    getTeamCount(),
    db.select().from(teams),
    db.select({ team: scores.team, game: scores.game, score: scores.score, at: scores.at }).from(scores),
    getScoreFormats(),
  ])
  const board = buildBoard({
    teamCount,
    names: Object.fromEntries(teamRows.map((row) => [row.id, row.name])),
    scores: scoreRows,
    formats,
    settings: parseSettings(configMap),
  })
  const timer = parseTimer(configMap.timer)
  const durations = parseTimerDurations(configMap.timerDurations)
  return json({
    ...board,
    timer: timer ? { ...timer, name: board.rounds[timer.round - 1].name } : null,
    timerDurations: durations,
    timerSound: configMap.timerSound !== 'false',
  })
}

async function getScoreFormats(): Promise<ScoreFormats> {
  try {
    const formats = JSON.parse(await getConfig('scoreFormats', JSON.stringify(DEFAULT_SCORE_FORMATS))) as ScoreFormats
    const roundThreeTotal = formats[3]?.reduce((sum, criterion) => sum + Number(criterion.max || 0), 0)
    if (roundThreeTotal === 100) {
      formats[3] = formats[3].map((criterion) => ({ ...criterion, max: criterion.max * 2 }))
      await db.insert(config).values({ key: 'scoreFormats', value: JSON.stringify(formats) }).onConflictDoUpdate({ target: config.key, set: { value: JSON.stringify(formats) } })
    }
    return formats
  } catch {
    return DEFAULT_SCORE_FORMATS
  }
}

async function getCoordinatorTeams(name: string) {
  const rows = await db.select({ teamId: coordinatorTeams.teamId }).from(coordinatorTeams)
    .where(eq(coordinatorTeams.coordinator, name)).orderBy(asc(coordinatorTeams.teamId))
  return rows.map((row) => row.teamId)
}

function verifyCoordinatorPin(pin: string, storedHash: string) {
  if (pin.length < 6 || pin.length > 64) return false
  const [salt, expectedHex] = String(storedHash || '').split(':')
  if (!salt || !/^[a-f0-9]{128}$/i.test(expectedHex || '')) return false
  const expected = Buffer.from(expectedHex, 'hex')
  const actual = scryptSync(pin, salt, expected.length)
  return expected.length === actual.length && timingSafeEqual(expected, actual)
}

function recordAuthFailure(request: Request) {
  const ip = requestIp(request)
  const attempt = attempts.get(ip) || { count: 0, until: 0 }
  attempt.count += 1
  if (attempt.count >= 5) {
    attempt.count = 0
    attempt.until = Date.now() + 60_000
  }
  attempts.set(ip, attempt)
}

async function identityFromRequest(request: Request): Promise<Identity | null> {
  const blocked = attempts.get(requestIp(request))
  if (blocked?.until && blocked.until > Date.now()) return null
  const pin = request.headers.get('x-pin') || ''
  if (!pin) return null
  if (adminPin() && pin === adminPin()) {
    attempts.delete(requestIp(request))
    return { role: 'admin' }
  }
  const name = request.headers.get('x-coordinator') || ''
  const [coordinator] = name
    ? await db.select({ name: coordinators.name, pinHash: coordinators.pinHash }).from(coordinators).where(eq(coordinators.name, name)).limit(1)
    : []
  if (!coordinator || !verifyCoordinatorPin(pin, coordinator.pinHash)) {
    recordAuthFailure(request)
    return null
  }
  attempts.delete(requestIp(request))
  return { role: 'coordinator', name: coordinator.name, teams: await getCoordinatorTeams(coordinator.name) }
}

async function requireIdentity(request: Request, adminOnly = false): Promise<{ identity: Identity } | { response: NextResponse }> {
  const blocked = attempts.get(requestIp(request))
  if (blocked?.until && blocked.until > Date.now()) return { response: error('Too many attempts. Try again in one minute.', 429) }
  const identity = await identityFromRequest(request)
  if (!identity) return { response: error('Coordinator sign-in required.', 401) }
  if (adminOnly && identity.role !== 'admin') return { response: error('Admin access required.', 403) }
  return { identity }
}

async function getTeamCount() {
  return Number(await getConfig('teams', '30'))
}

async function getState(request: Request) {
  const suppliedPin = request.headers.has('x-pin')
  const identity = suppliedPin ? await identityFromRequest(request) : null
  if (suppliedPin && !identity) {
    const blocked = attempts.get(requestIp(request))
    return error(blocked?.until && blocked.until > Date.now() ? 'Too many attempts. Try again in one minute.' : 'Coordinator sign-in required.', blocked?.until && blocked.until > Date.now() ? 429 : 401)
  }

  const teamCount = await getTeamCount()
  const configMap = await getAllConfig()
  const settings = parseSettings(configMap)
  const ranked = settings.ranking
  const allTeamIds = Array.from({ length: teamCount }, (_, index) => index + 1)
  const visibleTeams = identity?.role === 'coordinator' ? identity.teams : allTeamIds
  const visibleSet = new Set(visibleTeams)
  const teamRows = await db.select().from(teams)
  const names = Object.fromEntries(teamRows.filter((row) => visibleSet.has(row.id)).map((row) => [row.id, row.name]))
  const scoreRows = await db.select().from(scores).where(lte(scores.team, teamCount)).orderBy(desc(scores.at))
  // Anonymous callers (the public display) never receive scores for unrevealed rounds.
  const revealedSet = new Set(settings.revealedRounds)
  const visibleScores = scoreRows
    .filter((row) => visibleSet.has(row.team) && (identity || revealedSet.has(row.game)))
    .map((row) => ({ ...row, detail: row.detail || {} }))
  const latestScore = visibleScores[0]
  const coordinatorNames = identity
    ? identity.role === 'admin'
      ? (await db.select({ name: coordinators.name }).from(coordinators).orderBy(asc(coordinators.name))).map((row) => row.name)
      : [identity.name]
    : []
  let coordinatorRoster: Array<{ name: string; hasPin: boolean; teams: number[] }> = []
  if (identity?.role === 'admin') {
    const roster = await db.select({ name: coordinators.name, pinHash: coordinators.pinHash }).from(coordinators).orderBy(asc(coordinators.name))
    coordinatorRoster = await Promise.all(roster.map(async (coordinator) => ({
      name: coordinator.name,
      hasPin: Boolean(coordinator.pinHash),
      teams: await getCoordinatorTeams(coordinator.name),
    })))
  }

  return json({
    teams: teamCount,
    teamIds: visibleTeams,
    ranked,
    names,
    scores: visibleScores,
    latest: latestScore ? { team: latestScore.team, game: latestScore.game, score: latestScore.score, by: latestScore.by, at: latestScore.at } : null,
    now: Date.now(),
    coordinators: coordinatorNames,
    coordinatorRoster,
    scoreFormats: await getScoreFormats(),
    settings: identity ? {
      ...settings,
      timer: parseTimer(configMap.timer),
      timerDurations: parseTimerDurations(configMap.timerDurations),
      timerSound: configMap.timerSound !== 'false',
    } : { ranking: settings.ranking, revealedRounds: settings.revealedRounds },
  })
}

async function login(request: Request) {
  const ip = requestIp(request)
  const previous = attempts.get(ip)
  if (previous?.until && Date.now() < previous.until) return error('Too many attempts. Try again in one minute.', 429)
  const body = await getBody(request)
  const pin = String(body.pin || '')
  if (adminPin() && pin === adminPin()) {
    if (!adminEmail() || String(body.email || '').toLowerCase() !== adminEmail()) return error('Use the administrator email assigned to this event.', 401)
    attempts.delete(ip)
    return json({ role: 'admin' })
  }

  const name = String(body.coordinator || '').trim()
  const [coordinator] = name
    ? await db.select({ name: coordinators.name, pinHash: coordinators.pinHash }).from(coordinators).where(eq(coordinators.name, name)).limit(1)
    : []
  if (coordinator?.pinHash && verifyCoordinatorPin(pin, coordinator.pinHash) && (await getCoordinatorTeams(coordinator.name)).length) {
    attempts.delete(ip)
    return json({ role: 'coordinator', coordinator: coordinator.name })
  }
  recordAuthFailure(request)
  return error('Coordinator name or personal PIN did not match, or no teams are assigned.', 401)
}

async function handle(request: Request, context: RouteContext) {
  const { path } = await context.params
  const [resource, second, third] = path
  const method = request.method

  if (method === 'GET' && resource === 'state') return getState(request)
  if (method === 'GET' && resource === 'board') return getBoard()

  if (resource === 'timer' && method === 'PUT') {
    const access = await requireIdentity(request, true)
    if ('response' in access) return access.response
    const body = await getBody(request)
    const configMap = await getAllConfig()
    const durations = parseTimerDurations(configMap.timerDurations)
    const current = parseTimer(configMap.timer)
    const now = Date.now()
    const remainingNow = (timer: TimerState) => timer.running && timer.endsAt ? Math.max(0, timer.endsAt - now) : timer.remaining
    let next: TimerState | null = current
    const action = String(body.action || '')
    if (action === 'start') {
      const round = Number(body.round)
      if (!ROUNDS.includes(round)) return error('Choose a valid round.', 400)
      const duration = durations[round] * 1000
      next = { round, duration, running: true, endsAt: now + duration, remaining: duration, sound: configMap.timerSound !== 'false' }
    } else if (!current && action !== 'clear') {
      return error('Start a round timer first.', 400)
    } else if (current && action === 'pause') {
      next = { ...current, running: false, endsAt: null, remaining: remainingNow(current) }
    } else if (current && action === 'resume') {
      const remaining = remainingNow(current)
      next = remaining > 0 ? { ...current, running: true, endsAt: now + remaining, remaining } : current
    } else if (current && action === 'reset') {
      next = { ...current, running: false, endsAt: null, remaining: current.duration }
    } else if (current && action === 'add') {
      const seconds = Number(body.seconds)
      if (!Number.isInteger(seconds) || Math.abs(seconds) > 3600) return error('Adjust the timer by up to 60 minutes.', 400)
      const remaining = Math.max(0, remainingNow(current) + seconds * 1000)
      next = { ...current, duration: Math.max(remaining, current.duration + seconds * 1000), remaining, endsAt: current.running ? now + remaining : null }
    } else if (action === 'clear') {
      next = null
    } else {
      return error('Unknown timer action.', 400)
    }
    await setConfig('timer', next ? JSON.stringify(next) : 'null')
    return json({ ok: true, timer: next })
  }
  if (method === 'GET' && resource === 'coordinator-options') {
    const roster = await db.select({ name: coordinators.name, pinHash: coordinators.pinHash }).from(coordinators).where(sql`${coordinators.pinHash} <> ''`).orderBy(asc(coordinators.name))
    const ready = await Promise.all(roster.map(async (coordinator) => ({ coordinator, assigned: await getCoordinatorTeams(coordinator.name) })))
    return json({ coordinators: ready.filter(({ assigned }) => assigned.length).map(({ coordinator }) => coordinator.name) })
  }
  if (method === 'POST' && resource === 'login') return login(request)

  if (resource === 'scores' && !second && method === 'DELETE') {
    const access = await requireIdentity(request, true)
    if ('response' in access) return access.response
    const deleted = await db.delete(scores).returning({ team: scores.team })
    return json({ ok: true, cleared: deleted.length })
  }

  if (resource === 'scores' && second === 'bulk' && method === 'POST') {
    const access = await requireIdentity(request)
    if ('response' in access) return access.response
    const body = await getBody(request)
    const formats = await getScoreFormats()
    const format = formats[3]
    if (body.game !== 3 || !Array.isArray(body.rows) || format.length !== 1) return error('CSV score upload requires a single-category Find the Imposter format.', 400)
    const teamCount = await getTeamCount()
    const entries = body.rows.map((row: { team: unknown; score: unknown }) => ({ team: Number(row.team), score: Number(row.score) }))
    if (entries.some((row: { team: number; score: number }) => !Number.isInteger(row.team) || row.team < 1 || row.team > teamCount || !validateScore(3, row.score, { criteria: { [format[0].id]: row.score } }, formats))) {
      return error('One or more CSV rows are invalid.', 400)
    }
    const assignedTeams = access.identity.role === 'coordinator' ? new Set(access.identity.teams) : null
    if (assignedTeams && entries.some((row: { team: number }) => !assignedTeams.has(row.team))) return error('CSV includes teams not assigned to your coordinator account.', 403)
    await db.transaction(async (transaction) => {
      for (const row of entries) {
        await transaction.insert(scores).values({
          team: row.team,
          game: 3,
          score: row.score,
          detail: { criteria: { [format[0].id]: row.score } },
          by: `${access.identity.role === 'coordinator' ? access.identity.name : String(body.by || 'Admin').trim().slice(0, 80)} (CSV)`,
          at: Date.now(),
        }).onConflictDoUpdate({ target: [scores.team, scores.game], set: { score: row.score, detail: { criteria: { [format[0].id]: row.score } }, by: `${access.identity.role === 'coordinator' ? access.identity.name : String(body.by || 'Admin').trim().slice(0, 80)} (CSV)`, at: Date.now() } })
      }
    })
    return json({ ok: true, updated: entries.length })
  }

  if (resource === 'csv' && second === 'preview' && method === 'POST') {
    const access = await requireIdentity(request)
    if ('response' in access) return access.response
    const body = await getBody(request)
    const teamCount = await getTeamCount()
    const teamRows = await db.select().from(teams)
    const state = { teams: teamCount, names: Object.fromEntries(teamRows.map((row) => [row.id, row.name])) }
    const parsed = parseCsv(String(body.csv || ''), state)
    if (access.identity.role === 'coordinator') {
      const assigned = new Set(access.identity.teams)
      const denied = parsed.rows.filter((row: { team: number }) => !assigned.has(row.team))
      parsed.rows = parsed.rows.filter((row: { team: number }) => assigned.has(row.team))
      parsed.skipped.push(...denied.map((row: { team: number }) => ({ row: `Team ${row.team}`, reason: 'Team is not assigned to your coordinator account' })))
    }
    return json(parsed)
  }

  if (resource === 'scores' && second && third && method === 'PUT') {
    const access = await requireIdentity(request)
    if ('response' in access) return access.response
    const teamId = Number(second)
    const game = Number(third)
    const body = await getBody(request)
    const teamCount = await getTeamCount()
    if (!Number.isInteger(teamId) || teamId < 1 || teamId > teamCount || ![1, 2, 3].includes(game)) return error('Invalid team or round.', 400)
    if (access.identity.role === 'coordinator' && !access.identity.teams.includes(teamId)) return error('This team is not assigned to your coordinator account.', 403)
    if (body.score === null || body.score === '') {
      await db.delete(scores).where(and(eq(scores.team, teamId), eq(scores.game, game)))
      return json({ ok: true })
    }
    const formats = await getScoreFormats()
    const detail = body.detail || {}
    const score = calculateScore(game, detail, formats)
    if (!validateScore(game, score, detail, formats)) return error('Enter a valid score for every evaluation category.', 400)
    const by = access.identity.role === 'coordinator' ? access.identity.name : String(body.by || 'Admin').trim().slice(0, 80)
    await db.insert(scores).values({ team: teamId, game, score, detail, by, at: Date.now() }).onConflictDoUpdate({
      target: [scores.team, scores.game],
      set: { score, detail, by, at: Date.now() },
    })
    return json({ ok: true, score })
  }

  if (resource === 'scores' && second && third && method === 'DELETE') {
    const access = await requireIdentity(request)
    if ('response' in access) return access.response
    const teamId = Number(second)
    const game = Number(third)
    const teamCount = await getTeamCount()
    if (!Number.isInteger(teamId) || teamId < 1 || teamId > teamCount || ![1, 2, 3].includes(game)) return error('Invalid team or round.', 400)
    if (access.identity.role === 'coordinator' && !access.identity.teams.includes(teamId)) return error('This team is not assigned to your coordinator account.', 403)
    await db.delete(scores).where(and(eq(scores.team, teamId), eq(scores.game, game)))
    return json({ ok: true })
  }

  if (resource === 'score-formats' && second && method === 'PUT') {
    const access = await requireIdentity(request, true)
    if ('response' in access) return access.response
    const game = Number(second)
    const body = await getBody(request)
    if (![1, 2, 3].includes(game)) return error('Choose a valid round.', 400)
    const expectedTotal = game === 3 ? 200 : 100
    const criteria = normalizeScoreFormat(body.criteria, expectedTotal)
    if (!criteria) return error(`Add 1–8 criteria with valid names and maximum points totaling exactly ${expectedTotal}.`, 400)
    const formats = await getScoreFormats()
    const previous = formats[game] || DEFAULT_SCORE_FORMATS[game as keyof typeof DEFAULT_SCORE_FORMATS]
    const changed = JSON.stringify(previous) !== JSON.stringify(criteria)
    let cleared = 0
    if (changed) {
      const deleted = await db.delete(scores).where(eq(scores.game, game)).returning({ team: scores.team })
      cleared = deleted.length
      formats[game] = criteria
      await db.insert(config).values({ key: 'scoreFormats', value: JSON.stringify(formats) }).onConflictDoUpdate({ target: config.key, set: { value: JSON.stringify(formats) } })
    }
    return json({ ok: true, changed, cleared, criteria })
  }

  if (resource === 'teams' && second && method === 'PUT') {
    const access = await requireIdentity(request, true)
    if ('response' in access) return access.response
    const id = Number(second)
    const body = await getBody(request)
    const name = String(body.name || '').trim().slice(0, 50)
    if (!Number.isInteger(id) || id < 1 || id > 100 || !name) return error('Enter a team name.', 400)
    await db.insert(teams).values({ id, name }).onConflictDoUpdate({ target: teams.id, set: { name } })
    return json({ ok: true })
  }

  if (resource === 'config' && method === 'PUT') {
    const access = await requireIdentity(request, true)
    if ('response' in access) return access.response
    const body = await getBody(request)
    if (body.teams !== undefined) {
      if (!Number.isInteger(body.teams) || body.teams < 1 || body.teams > 100) return error('Team count must be 1–100.', 400)
      await db.insert(config).values({ key: 'teams', value: String(body.teams) }).onConflictDoUpdate({ target: config.key, set: { value: String(body.teams) } })
      await db.delete(coordinatorTeams).where(sql`${coordinatorTeams.teamId} > ${body.teams}`)
    }
    if (body.ranked !== undefined) {
      const value = body.ranked ? 'true' : 'false'
      await db.insert(config).values({ key: 'ranked', value }).onConflictDoUpdate({ target: config.key, set: { value } })
    }
    const settings = parseSettings(await getAllConfig())
    if (body.revealedRounds !== undefined) {
      const rounds = normalizeRounds(body.revealedRounds)
      if (!rounds) return error('Choose valid rounds to reveal.', 400)
      await setConfig('revealedRounds', JSON.stringify(rounds))
      settings.revealedRounds = rounds
    }
    if (body.revealRound !== undefined) {
      const round = Number(body.revealRound)
      if (!ROUNDS.includes(round)) return error('Choose a valid round to reveal.', 400)
      const rounds = normalizeRounds([...settings.revealedRounds, round]) as number[]
      await setConfig('revealedRounds', JSON.stringify(rounds))
      // A cue lets every display play the same countdown before the scores decrypt.
      await setConfig('revealCue', body.countdown ? JSON.stringify({ round, at: Date.now() }) : '')
      settings.revealedRounds = rounds
    }
    if (body.animations !== undefined) await setConfig('animations', body.animations ? 'true' : 'false')
    if (body.timerSound !== undefined) await setConfig('timerSound', body.timerSound ? 'true' : 'false')
    if (body.displayMode !== undefined) {
      if (!DISPLAY_MODES.includes(body.displayMode)) return error('Choose a valid display mode.', 400)
      await setConfig('displayMode', body.displayMode)
    }
    if (body.currentRound !== undefined) {
      const round = Number(body.currentRound)
      if (round !== 0 && !ROUNDS.includes(round)) return error('Choose a valid current round.', 400)
      await setConfig('currentRound', String(round))
    }
    if (body.timerDurations !== undefined) {
      const input = body.timerDurations || {}
      const durations = parseTimerDurations(await getConfig('timerDurations', '{}'))
      for (const round of ROUNDS) {
        if (input[round] === undefined) continue
        const seconds = Number(input[round])
        if (!Number.isInteger(seconds) || seconds < 10 || seconds > 7200) return error('Round timers must be between 10 seconds and 120 minutes.', 400)
        durations[round] = seconds
      }
      await setConfig('timerDurations', JSON.stringify(durations))
    }
    if (body.champion !== undefined) {
      if (body.champion === 'announce') {
        const ranking = body.ranked !== undefined ? Boolean(body.ranked) : settings.ranking
        if (!ranking) return error('Publish rankings before announcing the champion.', 400)
        if (!settings.revealedRounds.length) return error('Reveal at least one round before announcing the champion.', 400)
        await setConfig('championCue', String(Date.now()))
      } else {
        await setConfig('championCue', '0')
      }
    }
    return json({ ok: true })
  }

  if (resource === 'coordinators' && !second && method === 'POST') {
    const access = await requireIdentity(request, true)
    if ('response' in access) return access.response
    const body = await getBody(request)
    const name = String(body.name || '').trim().slice(0, 60)
    const pin = String(body.pin || '').trim()
    if (!name) return error('Enter a coordinator name.', 400)
    if (pin.length < 6 || pin.length > 64) return error('Coordinator PINs must be 6–64 characters.', 400)
    if (pin === adminPin()) return error('Choose a coordinator PIN different from the administrator PIN.', 400)
    const salt = randomBytes(16).toString('hex')
    const pinHash = `${salt}:${scryptSync(pin, salt, 64).toString('hex')}`
    try {
      await db.insert(coordinators).values({ name, pinHash })
    } catch {
      return error('That coordinator is already on the crew roster.', 409)
    }
    return json({ ok: true })
  }

  if (resource === 'coordinators' && second && method === 'PATCH') {
    const access = await requireIdentity(request, true)
    if ('response' in access) return access.response
    const name = second
    const [existing] = await db.select({ name: coordinators.name }).from(coordinators).where(eq(coordinators.name, name)).limit(1)
    if (!existing) return error('Coordinator not found.', 404)
    const body = await getBody(request)
    const pin = body.pin === undefined ? '' : String(body.pin).trim()
    if (pin && (pin.length < 6 || pin.length > 64)) return error('Coordinator PINs must be 6–64 characters.', 400)
    if (pin && pin === adminPin()) return error('Choose a coordinator PIN different from the administrator PIN.', 400)
    let assignedTeams: number[] | undefined
    if (body.teams !== undefined) {
      const teamCount = await getTeamCount()
      if (!Array.isArray(body.teams)) return error('Choose valid assigned teams.', 400)
      assignedTeams = [...new Set(body.teams.map(Number))]
      if (assignedTeams.some((team) => !Number.isInteger(team) || team < 1 || team > teamCount)) return error('Choose valid assigned teams.', 400)
    }
    await db.transaction(async (transaction) => {
      if (pin) {
        const salt = randomBytes(16).toString('hex')
        const pinHash = `${salt}:${scryptSync(pin, salt, 64).toString('hex')}`
        await transaction.update(coordinators).set({ pinHash }).where(eq(coordinators.name, name))
      }
      if (assignedTeams) {
        await transaction.delete(coordinatorTeams).where(eq(coordinatorTeams.coordinator, name))
        if (assignedTeams.length) await transaction.insert(coordinatorTeams).values(assignedTeams.map((teamId) => ({ coordinator: name, teamId })))
      }
    })
    return json({ ok: true })
  }

  if (resource === 'coordinators' && second && method === 'DELETE') {
    const access = await requireIdentity(request, true)
    if ('response' in access) return access.response
    await db.delete(coordinators).where(eq(coordinators.name, second))
    return json({ ok: true })
  }

  return error('Not found.', 404)
}

export const GET = handle
export const POST = handle
export const PUT = handle
export const PATCH = handle
export const DELETE = handle
