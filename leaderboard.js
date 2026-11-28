// Single source of truth for leaderboard visibility, eligibility and ranking.
// Used by the API to build the public projector board. Hidden scores never
// leave this module: the board only carries values for revealed rounds.

const ROUNDS = [1, 2, 3]
const ROUND_NAMES = { 1: 'Tower Titans', 2: 'Decode Chaos', 3: 'Find the Imposter' }
const DISPLAY_MODES = ['live', 'ranked']

function parseJson(value, fallback) {
  try {
    return value === undefined || value === null || value === '' ? fallback : JSON.parse(value)
  } catch {
    return fallback
  }
}

function normalizeRounds(value) {
  if (!Array.isArray(value)) return null
  return [...new Set(value.map(Number))].filter((round) => ROUNDS.includes(round)).sort((a, b) => a - b)
}

// `config` is a plain { key: value } map of the config table.
function parseSettings(config = {}) {
  // Backward compatibility: before score reveal existed every score was public,
  // so a missing key means "all rounds revealed".
  const revealedRounds = normalizeRounds(parseJson(config.revealedRounds, null)) ?? [...ROUNDS]
  const cue = parseJson(config.revealCue, null)
  const currentRound = Number(config.currentRound || 0)
  return {
    ranking: config.ranked === 'true',
    revealedRounds,
    animations: config.animations !== 'false',
    displayMode: DISPLAY_MODES.includes(config.displayMode) ? config.displayMode : 'live',
    currentRound: ROUNDS.includes(currentRound) ? currentRound : 0,
    revealCue: cue && ROUNDS.includes(Number(cue.round)) && Number.isFinite(Number(cue.at)) ? { round: Number(cue.round), at: Number(cue.at) } : null,
    championCue: Number(config.championCue || 0) || 0,
  }
}

function roundMax(formats, game) {
  return (formats?.[game] || []).reduce((sum, criterion) => sum + Number(criterion.max || 0), 0)
}

// Standard competition ranking (1, 1, 3). Equal scores share a rank; inside a
// tie the order is by team number, matching the original leaderboard rule.
function rankEntries(entries) {
  const sorted = [...entries].sort((a, b) => b.score - a.score || a.team - b.team)
  const leader = sorted.length ? sorted[0].score : 0
  const counts = new Map()
  for (const entry of sorted) counts.set(entry.score, (counts.get(entry.score) || 0) + 1)
  let previous = null
  return sorted.map((entry, index) => {
    const rank = previous && previous.score === entry.score ? previous.rank : index + 1
    const above = sorted.slice(0, index).reverse().find((item) => item.score > entry.score)
    const ranked = {
      team: entry.team,
      score: entry.score,
      rank,
      tied: counts.get(entry.score) > 1,
      gapToLeader: leader - entry.score,
      gapToNext: above ? above.score - entry.score : 0,
    }
    previous = ranked
    return ranked
  })
}

/**
 * @param {{ teamCount: number, names?: Record<number, string>, scores?: Array<{ team: number, game: number, score: number, at?: number | null }>, formats: Record<number, Array<{ max: number }>>, settings: ReturnType<typeof parseSettings>, now?: number }} input
 */
function buildBoard({ teamCount, names = {}, scores = [], formats, settings, now = Date.now() }) {
  const teamIds = Array.from({ length: teamCount }, (_, index) => index + 1)
  const revealed = new Set(settings.revealedRounds)
  const byKey = new Map(scores.filter((row) => row.team >= 1 && row.team <= teamCount && ROUNDS.includes(row.game)).map((row) => [`${row.team}:${row.game}`, row]))

  const rounds = ROUNDS.map((game) => {
    const submitted = teamIds.filter((team) => byKey.has(`${team}:${game}`)).length
    return { game, name: ROUND_NAMES[game], max: roundMax(formats, game), submitted, revealed: revealed.has(game), complete: submitted === teamCount && teamCount > 0 }
  })
  const maxTotal = rounds.reduce((sum, round) => sum + round.max, 0)

  const teams = teamIds.map((team) => {
    const teamRounds = {}
    let submittedCount = 0
    let revealedCount = 0
    let total = 0
    for (const game of ROUNDS) {
      const row = byKey.get(`${team}:${game}`)
      if (!row) {
        teamRounds[game] = { status: 'pending' }
        continue
      }
      submittedCount += 1
      if (!revealed.has(game)) {
        teamRounds[game] = { status: 'hidden' }
        continue
      }
      const score = Number(row.score)
      revealedCount += 1
      total += score
      teamRounds[game] = { status: 'revealed', score }
    }
    return {
      team,
      name: names[team] || `Team ${team}`,
      rounds: teamRounds,
      submittedCount,
      revealedCount,
      hiddenCount: submittedCount - revealedCount,
      // Pending and hidden rounds are never treated as zero: with nothing
      // revealed there is no eligible total at all.
      total: revealedCount ? total : null,
    }
  })

  let standings = null
  if (settings.ranking) {
    standings = { overall: rankEntries(teams.filter((team) => team.total !== null).map((team) => ({ team: team.team, score: team.total }))) }
    for (const game of ROUNDS) {
      standings[game] = revealed.has(game)
        ? rankEntries(teams.filter((team) => team.rounds[game].status === 'revealed').map((team) => ({ team: team.team, score: team.rounds[game].score })))
        : []
    }
  }

  const submitted = rounds.reduce((sum, round) => sum + round.submitted, 0)
  const revealedScores = rounds.reduce((sum, round) => sum + (round.revealed ? round.submitted : 0), 0)
  const activeRounds = rounds.filter((round) => round.submitted > 0)
  const autoRound = activeRounds.find((round) => !round.complete) || activeRounds[activeRounds.length - 1]
  const current = settings.currentRound ? rounds[settings.currentRound - 1] : autoRound
  const lastActivityAt = scores.reduce((latest, row) => Math.max(latest, Number(row.at || 0)), 0) || null

  return {
    settings: {
      ranking: settings.ranking,
      revealedRounds: settings.revealedRounds,
      animations: settings.animations,
      displayMode: settings.displayMode,
    },
    cues: {
      reveal: settings.revealCue && revealed.has(settings.revealCue.round) ? settings.revealCue : null,
      champion: settings.ranking && settings.championCue ? settings.championCue : null,
    },
    rounds,
    maxTotal,
    currentRound: current ? { game: current.game, name: current.name, submitted: current.submitted, complete: current.complete, auto: !settings.currentRound } : null,
    teams,
    standings,
    stats: { teams: teamCount, submitted, possible: teamCount * ROUNDS.length, revealed: revealedScores },
    lastActivityAt,
    now,
  }
}

module.exports = { ROUNDS, ROUND_NAMES, DISPLAY_MODES, parseSettings, rankEntries, buildBoard, normalizeRounds }
