const DEFAULT_SCORE_FORMATS = {
  1: [
    { id: 'tower-completion', label: 'Tower Completion', max: 60 },
    { id: 'stability', label: 'Stability', max: 30 },
    { id: 'rule-compliance', label: 'Rule Compliance', max: 10 },
  ],
  2: [
    { id: 'correct-puzzle-answers', label: 'Four Correct Puzzle Answers', max: 40 },
    { id: 'correct-final-code', label: 'Correct Final Code', max: 40 },
    { id: 'rule-compliance', label: 'Rule Compliance', max: 20 },
  ],
  3: [{ id: 'score-awarded', label: 'Points Awarded', max: 200 }],
}

function calculateScore(game, detail = {}, formats = DEFAULT_SCORE_FORMATS) {
  const criteria = detail.criteria
  if (criteria && typeof criteria === 'object') {
    return (formats[game] || []).reduce((total, item) => total + Number(criteria[item.id] || 0), 0)
  }

  if (game === 1) return Number(detail.floors || 0) * 10 + Number(detail.stable || 0) * 5 + (detail.order ? 10 : 0)
  if (game === 2) return Number(detail.puzzles || 0) * 10 + (detail.code ? 40 : 0) + (detail.rules ? 20 : 0)
  if (game === 3) return Number(detail.score)
  throw new Error('Unknown game')
}

function validateScore(game, score, detail = {}, formats = DEFAULT_SCORE_FORMATS) {
  if (!Number.isFinite(score) || score < 0 || score > (game === 3 ? 200 : 100)) return false
  const format = formats[game]
  if (!format) return false

  if (detail.criteria && typeof detail.criteria === 'object' && !Array.isArray(detail.criteria)) {
    const ids = format.map((item) => item.id)
    const entries = Object.entries(detail.criteria)
    if (entries.length !== ids.length || entries.some(([id, value]) => !ids.includes(id) || !Number.isInteger(value))) return false
    if (entries.some(([id, value]) => value < 0 || value > format.find((item) => item.id === id).max)) return false
    return Math.abs(calculateScore(game, detail, formats) - score) < 0.001
  }

  if (game === 1 && (!Number.isInteger(+detail.floors) || +detail.floors < 0 || +detail.floors > 6 || !Number.isInteger(+detail.stable) || +detail.stable < 0 || +detail.stable > +detail.floors || typeof detail.order !== 'boolean')) return false
  if (game === 2 && (!Number.isInteger(+detail.puzzles) || +detail.puzzles < 0 || +detail.puzzles > 4 || typeof detail.code !== 'boolean' || typeof detail.rules !== 'boolean')) return false
  return [1, 2, 3].includes(game) && Math.abs(calculateScore(game, detail) - score) < 0.001
}

function validateScoreFormat(criteria, expectedTotal = 100) {
  if (!Array.isArray(criteria) || criteria.length < 1 || criteria.length > 8) return false
  const ids = new Set()
  let total = 0

  for (const item of criteria) {
    if (!item || typeof item !== 'object') return false
    const id = String(item.id || '')
    const label = String(item.label || '').trim()
    const max = item.max
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id) || ids.has(id)) return false
    if (!label || label.length > 80 || !Number.isInteger(max) || max < 1 || max > expectedTotal) return false
    ids.add(id)
    total += max
  }

  return total === expectedTotal
}

function normalizeScoreFormat(criteria, expectedTotal = 100) {
  if (!validateScoreFormat(criteria, expectedTotal)) return null
  return criteria.map(({ id, label, max }) => ({
    id: String(id),
    label: String(label).trim(),
    max: Number(max),
  }))
}

module.exports = { DEFAULT_SCORE_FORMATS, calculateScore, validateScore, validateScoreFormat, normalizeScoreFormat }
