const test = require('node:test')
const assert = require('node:assert/strict')
const { buildBoard, parseSettings, rankEntries } = require('../leaderboard')
const { DEFAULT_SCORE_FORMATS } = require('../scoring')

const scores = [
  { team: 1, game: 1, score: 80, at: 1 },
  { team: 2, game: 1, score: 90, at: 2 },
  { team: 3, game: 1, score: 80, at: 3 },
  { team: 1, game: 2, score: 73, at: 4 }, // submitted, round 2 hidden below
  { team: 4, game: 2, score: 61, at: 5 },
]
const board = (config) => buildBoard({ teamCount: 5, names: { 1: 'Alpha' }, scores, formats: DEFAULT_SCORE_FORMATS, settings: parseSettings(config), now: 100 })

test('missing reveal setting keeps legacy behaviour (all rounds revealed)', () => {
  assert.deepEqual(parseSettings({}).revealedRounds, [1, 2, 3])
  assert.equal(parseSettings({}).ranking, false)
  assert.equal(parseSettings({}).animations, true)
  assert.equal(parseSettings({ displayMode: 'bogus' }).displayMode, 'live')
})

test('ranking OFF + reveal OFF: no scores, no ranks', () => {
  const result = board({ ranked: 'false', revealedRounds: '[]' })
  assert.equal(result.standings, null)
  assert.ok(result.teams.every((team) => team.total === null))
  assert.equal(result.teams[0].rounds[1].status, 'hidden')
  assert.equal(result.teams[4].rounds[1].status, 'pending')
  assert.equal(result.stats.revealed, 0)
  assert.equal(result.stats.submitted, 5)
})

test('ranking OFF + reveal ON: scores visible, no ranks', () => {
  const result = board({ ranked: 'false', revealedRounds: '[1,2,3]' })
  assert.equal(result.standings, null)
  assert.equal(result.teams[0].total, 153)
  assert.equal(result.teams[0].rounds[2].score, 73)
})

test('ranking ON + reveal OFF: suspense, empty standings', () => {
  const result = board({ ranked: 'true', revealedRounds: '[]' })
  assert.deepEqual(result.standings.overall, [])
  assert.deepEqual(result.standings[1], [])
})

test('ranking ON + partial reveal: ranks only from revealed rounds, ties share rank', () => {
  const result = board({ ranked: 'true', revealedRounds: '[1]' })
  const overall = result.standings.overall
  assert.deepEqual(overall.map((entry) => [entry.team, entry.rank, entry.score]), [[2, 1, 90], [1, 2, 80], [3, 2, 80]])
  assert.equal(overall[1].tied, true)
  assert.equal(overall[1].gapToNext, 10)
  assert.equal(overall[2].gapToLeader, 10)
  // Team 4 has only a hidden score and team 5 nothing: neither is ranked or treated as zero.
  assert.ok(!overall.some((entry) => entry.team === 4 || entry.team === 5))
  assert.equal(result.teams[3].total, null)
  assert.deepEqual(result.standings[2], [])
})

test('hidden scores never appear anywhere in the board payload', () => {
  const payload = JSON.stringify(board({ ranked: 'true', revealedRounds: '[1]' }))
  assert.ok(!payload.includes('73'))
  assert.ok(!payload.includes('61'))
})

test('competition ranking is stable by team number inside a tie', () => {
  const ranked = rankEntries([{ team: 9, score: 50 }, { team: 2, score: 50 }, { team: 5, score: 70 }, { team: 1, score: 10 }])
  assert.deepEqual(ranked.map((entry) => [entry.team, entry.rank]), [[5, 1], [2, 2], [9, 2], [1, 4]])
})

test('champion cue only surfaces with ranking on, reveal cue only for revealed rounds', () => {
  assert.equal(board({ ranked: 'false', championCue: '50' }).cues.champion, null)
  assert.equal(board({ ranked: 'true', championCue: '50' }).cues.champion, 50)
  assert.equal(board({ revealedRounds: '[1]', revealCue: '{"round":2,"at":5}' }).cues.reveal, null)
  assert.deepEqual(board({ revealedRounds: '[2]', revealCue: '{"round":2,"at":5}' }).cues.reveal, { round: 2, at: 5 })
})

test('current round is automatic unless set', () => {
  assert.equal(board({}).currentRound.game, 1)
  assert.equal(board({ currentRound: '3' }).currentRound.game, 3)
  const empty = buildBoard({ teamCount: 3, scores: [], formats: DEFAULT_SCORE_FORMATS, settings: parseSettings({}) })
  assert.equal(empty.currentRound, null)
  assert.equal(empty.maxTotal, 400)
})
