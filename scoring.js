function calculateScore(game, detail = {}) {
  if (game === 1) return Number(detail.floors || 0) * 10 + Number(detail.stable || 0) * 5 + (detail.order ? 10 : 0);
  if (game === 2) return Number(detail.puzzles || 0) * 10 + (detail.code ? 40 : 0) + (detail.rules ? 20 : 0);
  if (game === 3) return Number(detail.score);
  throw new Error('Unknown game');
}
function validateScore(game, score, detail = {}) {
  if (!Number.isFinite(score) || score < 0 || score > 100) return false;
  if (game === 3) return true;
  if (game === 1 && (!Number.isInteger(+detail.floors) || +detail.floors < 0 || +detail.floors > 6 || !Number.isInteger(+detail.stable) || +detail.stable < 0 || +detail.stable > +detail.floors || typeof detail.order !== 'boolean')) return false;
  if (game === 2 && (!Number.isInteger(+detail.puzzles) || +detail.puzzles < 0 || +detail.puzzles > 4 || typeof detail.code !== 'boolean' || typeof detail.rules !== 'boolean')) return false;
  return [1,2].includes(game) && Math.abs(calculateScore(game,detail)-score)<0.001;
}
module.exports = { calculateScore, validateScore };
