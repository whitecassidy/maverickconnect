const games = { 1: 'Tower Titans', 2: 'Decode Chaos', 3: 'Find the Imposter' }
const defaultFormats = {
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
  3: [{ id: 'score-awarded', label: 'Points Awarded', max: 100 }],
}

let state = null
let activeGame = 0
let pin = ''
let role = 'coordinator'
let adminMode = false
let csvRows = []
let formatGame = 1
let formatDraft = null

const $ = (selector) => document.querySelector(selector)
const $$ = (selector) => [...document.querySelectorAll(selector)]
const esc = (value) => String(value).replace(/[&<>"']/g, (char) => ({
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
}[char]))
const key = (team, game) => state.scores.find((item) => item.team === team && item.game === game)
const gameFormat = (game) => state.scoreFormats?.[game] || defaultFormats[game]
const coordinatorOptions = (selected = '') => {
  const coordinators = state?.coordinators || []
  const selectedName = coordinators.includes(selected) ? selected : ''
  const prompt = coordinators.length ? 'Select your name' : 'No coordinator names available'
  return `<option value="" disabled ${selectedName ? '' : 'selected'}>${prompt}</option>${coordinators.map((coordinator) => `<option value="${esc(coordinator)}"${coordinator === selectedName ? ' selected' : ''}>${esc(coordinator)}</option>`).join('')}`
}
const maximum = (game) => game === 0 ? 300 : gameFormat(game).reduce((sum, criterion) => sum + criterion.max, 0)
const name = (team) => state.names[team] || `Team ${team}`
const fmtAgo = (at) => {
  if (!at) return '—'
  const seconds = Math.max(0, Math.floor((Date.now() - at) / 1000))
  return seconds < 60 ? `${seconds}s ago` : seconds < 3600 ? `${Math.floor(seconds / 60)}m ago` : `${Math.floor(seconds / 3600)}h ago`
}

async function api(url, options = {}) {
  const headers = { 'Content-Type': 'application/json', ...(options.headers || {}) }
  if (pin) headers['x-pin'] = pin
  const response = await fetch(url, { ...options, headers })
  const data = await response.json().catch(() => ({}))
  if (!response.ok) throw Error(data.error || 'Something went wrong.')
  return data
}

function scoreFor(team, game) {
  const item = key(team, game)
  return item ? Number(item.score) : null
}

function total(team) {
  return [1, 2, 3].reduce((sum, game) => sum + (scoreFor(team, game) || 0), 0)
}

function standings() {
  return Array.from({ length: state.teams }, (_, index) => index + 1)
    .map((team) => ({ team, score: activeGame ? scoreFor(team, activeGame) : total(team) }))
    .sort((a, b) => {
      if (a.score === null && b.score !== null) return 1
      if (b.score === null && a.score !== null) return -1
      return (b.score || 0) - (a.score || 0) || a.team - b.team
    })
}

function criteriaValues(item, game) {
  if (!item) return {}
  const detail = item.detail || {}
  if (detail.criteria && typeof detail.criteria === 'object') return detail.criteria
  if (game === 1) return {
    'tower-completion': Number(detail.floors || 0) * 10,
    stability: Number(detail.stable || 0) * 5,
    'rule-compliance': detail.order ? 10 : 0,
  }
  if (game === 2) return {
    'correct-puzzle-answers': Number(detail.puzzles || 0) * 10,
    'correct-final-code': detail.code ? 40 : 0,
    'rule-compliance': detail.rules ? 20 : 0,
  }
  return { 'score-awarded': Number(detail.score ?? item.score) }
}

function renderCriteriaBreakdown(team, game) {
  const item = key(team, game)
  if (!item) return '<span class="criterion-pending">Awaiting score</span>'
  const values = criteriaValues(item, game)
  return `<div class="criteria-detail">${gameFormat(game).map((criterion) => {
    const value = Number(values[criterion.id] || 0)
    return `<span class="criterion-pill"><span>${esc(criterion.label)}</span><b>${value} / ${criterion.max}</b></span>`
  }).join('')}</div>`
}

function scoreChips(team) {
  return [1, 2, 3].map((game) => {
    const item = key(team, game)
    return `<span class="score-chip ${item ? 'scored' : 'pending'}">${item ? Number(item.score).toFixed(0) : '–'}</span>`
  }).join('')
}

function drawDisplay() {
  if (!state) return
  if (document.body.dataset.view === 'crew') {
    drawCrew()
    return
  }

  $('#team-count').textContent = state.teams
  $('#scores-in').textContent = `${state.scores.length} / ${state.teams * 3}`
  $('#score-progress').style.width = `${Math.min(100, state.scores.length / (state.teams * 3) * 100)}%`
  $('#ranking-banner').classList.toggle('hidden', state.ranked)
  $('#scores-heading').textContent = activeGame ? `${games[activeGame].toUpperCase()} · MARKS` : 'ROUND SCORES'
  $('#total-heading').textContent = activeGame ? 'ROUND TOTAL' : 'TOTAL'

  let data = standings()
  if (!state.ranked) data = data.sort((a, b) => a.team - b.team)
  const podium = $('#podium')
  podium.replaceChildren()
  if (state.ranked && activeGame === 0) {
    const leaders = data.filter((item) => item.score !== null).slice(0, 3)
    const order = [leaders[1], leaders[0], leaders[2]]
    podium.innerHTML = order.map((item, index) => item ? `<article class="podium-card place-${index === 0 ? 'silver' : index === 1 ? 'gold' : 'bronze'}"><span class="podium-place">${index === 0 ? '02' : index === 1 ? '01' : '03'} <i>${index === 0 ? 'SILVER' : index === 1 ? 'FIRST PLACE' : 'BRONZE'}</i></span><span class="podium-avatar">${esc(name(item.team).slice(0, 1))}</span><b>${esc(name(item.team))}</b><strong>${item.score}<small> PTS</small></strong><span class="podium-base"></span></article>` : '').join('')
  }

  const list = $('#leaderboard')
  list.innerHTML = data.map((item, index) => {
    const rank = item.score === null ? '—' : index && item.score === data[index - 1].score ? data[index - 1].rank : index + 1
    item.rank = rank
    const max = maximum(activeGame)
    const scoreContent = activeGame
      ? renderCriteriaBreakdown(item.team, activeGame)
      : `<div class="score-chips">${scoreChips(item.team)}</div>`
    return `<article class="team-row"><div class="team-identity"><span class="rank-number ${rank <= 3 && state.ranked ? 'rank-top' : ''}">${state.ranked ? rank : String(item.team).padStart(2, '0')}</span><span class="team-avatar">${esc(name(item.team).slice(0, 1))}</span><span><b>${esc(name(item.team))}</b><small>TEAM ${String(item.team).padStart(2, '0')}</small></span></div><div class="team-scores ${activeGame ? 'is-round' : ''}">${scoreContent}<div class="team-progress"><span style="width:${Math.min(100, (item.score || 0) / max * 100)}%"></span></div></div><strong class="team-total ${item.score === null ? 'muted' : ''}">${item.score === null ? '—' : item.score}<small> / ${max}</small></strong></article>`
  }).join('') || '<p class="empty-state">Waiting for the teams to take the floor.</p>'
  $('#updated-at').textContent = state.latest ? fmtAgo(state.latest.at).toUpperCase() : 'JUST NOW'
}

function drawCrew() {
  if (!state || !$('#crew-table')) return
  const savedCoordinator = sessionStorage.getItem('crew-name') || ''
  const activeCoordinator = (state.coordinators || []).includes(savedCoordinator) ? savedCoordinator : ''
  if (!activeCoordinator) sessionStorage.removeItem('crew-name')
  const coordinatorSelect = $('#crew-name')
  if (coordinatorSelect) {
    coordinatorSelect.innerHTML = coordinatorOptions(activeCoordinator)
    coordinatorSelect.value = activeCoordinator
    coordinatorSelect.disabled = !(state.coordinators || []).length
  }
  $('#crew-name-label').textContent = activeCoordinator || 'Coordinator'
  $('#crew-scores-in').textContent = `${state.scores.length} / ${state.teams * 3} SCORES`
  for (let game = 1; game <= 3; game += 1) {
    const count = state.scores.filter((item) => item.game === game).length
    const heading = $(`#game-head-${game}`)
    if (heading) heading.textContent = `${games[game].toUpperCase()} ${count}/${state.teams}`
  }

  const rows = Array.from({ length: state.teams }, (_, index) => index + 1)
  $('#crew-table').innerHTML = rows.map((team) => `<div class="crew-table-row"><button class="crew-team" data-team="${team}"><span class="crew-rank">${String(team).padStart(2, '0')}</span><b>${esc(name(team))}</b></button>${[1, 2, 3].map((game) => {
    const item = key(team, game)
    return `<button class="crew-score ${item ? 'has-score' : 'pending-score'}" data-team="${team}" data-game="${game}">${item ? Number(item.score).toFixed(0) : 'Pending'}${item ? '<span> pts</span>' : ''}</button>`
  }).join('')}<span class="crew-total">${total(team) || '—'}${total(team) ? '<small> pts</small>' : ''}</span></div>`).join('')
  $$('.crew-team,.crew-score').forEach((button) => button.onclick = () => openScore(Number(button.dataset.team), Number(button.dataset.game || activeGame || 1)))

  if (state.latest) {
    $('#latest-copy').textContent = `${name(state.latest.team)} · ${games[state.latest.game]} · ${state.latest.score} pts · ${state.latest.by}`
    $('#latest-time').textContent = fmtAgo(state.latest.at)
  } else {
    $('#latest-copy').textContent = 'No scores entered yet.'
    $('#latest-time').textContent = '—'
  }

  if (role === 'admin') {
    $('#team-setting').value = state.teams
    $('#rank-toggle').checked = state.ranked
    $('#coordinator-list').innerHTML = state.coordinators.map((coordinator) => `<span class="coordinator-chip">${esc(coordinator)}<button aria-label="Remove ${esc(coordinator)}" data-remove="${encodeURIComponent(coordinator)}">×</button></span>`).join('')
    $$('[data-remove]').forEach((button) => button.onclick = async () => {
      try {
        await api(`/api/coordinators/${button.dataset.remove}`, { method: 'DELETE' })
        await refresh()
        toast('Coordinator removed')
      } catch (error) {
        toast(error.message)
      }
    })
  }
  drawFormatEditor()
}

async function refresh() {
  try {
    state = await api('/api/state')
    drawDisplay()
    if ($('#admin-tools')) $('#admin-tools').classList.toggle('hidden', role !== 'admin')
  } catch (error) {
    toast(error.message)
  }
}

function initStream() {
  const stream = new EventSource('/api/stream')
  stream.onopen = () => {
    const connection = $('#connection')
    if (connection) connection.textContent = 'Live now'
    document.querySelector('.live-pill')?.classList.add('connected')
  }
  stream.onerror = () => {
    const connection = $('#connection')
    if (connection) connection.textContent = 'Reconnecting'
    document.querySelector('.live-pill')?.classList.remove('connected')
  }
  stream.addEventListener('change', refresh)
}

$$('.tab').forEach((button) => button.addEventListener('click', () => {
  $$('.tab').forEach((tab) => tab.classList.remove('active'))
  button.classList.add('active')
  activeGame = Number(button.dataset.game)
  for (let game = 1; game <= 3; game += 1) $(`#game-head-${game}`)?.classList.toggle('selected', activeGame === game)
  drawDisplay()
}))

function toast(text) {
  const element = $('#toast')
  if (!element) return
  element.textContent = text
  element.classList.add('show')
  setTimeout(() => element.classList.remove('show'), 2600)
}

function showLogin() {
  if (!$('#login-form')) return
  $('#login-form').onsubmit = async (event) => {
    event.preventDefault()
    const error = $('#login-error')
    try {
      const data = await api('/api/login', {
        method: 'POST',
        body: JSON.stringify({ pin: $('#pin-input').value, email: adminMode ? $('#admin-email').value : '' }),
      })
      pin = $('#pin-input').value
      role = data.role
      sessionStorage.setItem('crew-pin', pin)
      sessionStorage.setItem('crew-role', role)
      $('#login-panel').classList.add('hidden')
      $('#console').classList.remove('hidden')
      $('#crew-user').classList.remove('hidden')
      $('#role-label').textContent = role === 'admin' ? 'EVENT ADMIN' : 'COORDINATOR'
      $('#admin-tools').classList.toggle('hidden', role !== 'admin')
      $('#crew-name-label').textContent = sessionStorage.getItem('crew-name') || 'Coordinator'
      await refresh()
    } catch (loginError) {
      error.textContent = loginError.message
    }
  }

  $('#admin-mode').onclick = () => {
    adminMode = !adminMode
    $('#email-wrap').classList.toggle('hidden', !adminMode)
    $('#admin-mode').textContent = adminMode ? 'Coordinator sign in' : 'Administrator sign in'
    $('#login-error').textContent = ''
  }
  $('#logout').onclick = () => {
    sessionStorage.removeItem('crew-pin')
    sessionStorage.removeItem('crew-role')
    location.reload()
  }

  const savedPin = sessionStorage.getItem('crew-pin')
  if (savedPin) {
    pin = savedPin
    role = sessionStorage.getItem('crew-role') || 'coordinator'
    api('/api/state').then(() => {
      $('#login-panel').classList.add('hidden')
      $('#console').classList.remove('hidden')
      $('#crew-user').classList.remove('hidden')
      $('#admin-tools').classList.toggle('hidden', role !== 'admin')
      $('#role-label').textContent = role === 'admin' ? 'EVENT ADMIN' : 'COORDINATOR'
      refresh()
    }).catch(() => {
      sessionStorage.removeItem('crew-pin')
      sessionStorage.removeItem('crew-role')
      pin = ''
    })
  }
}

function openScore(team, game) {
  const dialog = $('#score-dialog')
  const old = key(team, game)
  const format = gameFormat(game)
  const values = criteriaValues(old, game)
  $('#dialog-title').textContent = name(team)
  let html = `<p class="modal-game">${games[game]} · TEAM ${String(team).padStart(2, '0')}</p>`
  html += format.map((criterion) => `<label>${esc(criterion.label)} <span class="criterion-max">/ ${criterion.max} pts</span><input type="number" min="0" max="${criterion.max}" step="1" inputmode="numeric" data-score-criterion="${esc(criterion.id)}" value="${old ? Number(values[criterion.id] || 0) : 0}"></label>`).join('')
  const selectedCoordinator = sessionStorage.getItem('crew-name') || ''
  const hasCoordinators = (state.coordinators || []).length > 0
  html += `<div class="live-calculation"><span>Calculated score</span><strong id="calc-score">${old ? old.score : '0'}<small> / ${maximum(game)}</small></strong></div><label>Your name<select id="entry-by" ${hasCoordinators ? '' : 'disabled'}>${coordinatorOptions(selectedCoordinator)}</select></label><p id="score-error" class="form-error"></p><div class="modal-actions"><button id="save-score" class="button button-dark" type="button">Save score <span>→</span></button>${old ? '<button id="clear-score" class="button button-light" type="button">Clear score</button>' : ''}</div>`
  $('#score-form-body').innerHTML = html

  const calculate = () => {
    const score = $$('[data-score-criterion]').reduce((sum, input) => sum + Number(input.value || 0), 0)
    $('#calc-score').innerHTML = `${score}<small> / ${maximum(game)}</small>`
  }
  $('#score-form-body').oninput = calculate
  $('#score-form-body').onchange = (event) => {
    if (event.target.id === 'entry-by') updateSelectedCoordinator(event.target.value)
  }
  $('#save-score').onclick = async () => {
    const by = $('#entry-by').value.trim()
    if (!by) {
      $('#score-error').textContent = 'Add your name before saving.'
      return
    }
    const criteria = Object.fromEntries($$('[data-score-criterion]').map((input) => [input.dataset.scoreCriterion, Number(input.value || 0)]))
    const score = Object.values(criteria).reduce((sum, value) => sum + value, 0)
    if (Object.values(criteria).some((value) => !Number.isInteger(value) || value < 0) || score > maximum(game)) {
      $('#score-error').textContent = 'Enter whole-number points within each category maximum.'
      return
    }
    sessionStorage.setItem('crew-name', by)
    $('#crew-name-label').textContent = by
    try {
      await api(`/api/scores/${team}/${game}`, { method: 'PUT', body: JSON.stringify({ score, detail: { criteria }, by }) })
      dialog.close()
      toast('Score saved and shared live')
      await refresh()
    } catch (error) {
      $('#score-error').textContent = error.message
    }
  }
  const clearButton = $('#clear-score')
  if (clearButton) clearButton.onclick = async () => {
    try {
      await api(`/api/scores/${team}/${game}`, { method: 'DELETE' })
      dialog.close()
      toast('Score marked pending')
      await refresh()
    } catch (error) {
      toast(error.message)
    }
  }
  dialog.showModal()
}

function activeFormatDraft() {
  if (formatDraft) return formatDraft
  return structuredClone(gameFormat(formatGame))
}

function renderFormatTotal() {
  const criteria = activeFormatDraft()
  const totalPoints = criteria.reduce((sum, criterion) => sum + (Number(criterion.max) || 0), 0)
  const valid = totalPoints === 100 && criteria.length > 0 && criteria.every((criterion) => String(criterion.label || '').trim() && Number(criterion.max) > 0)
  const totalElement = $('#criteria-total')
  if (!totalElement) return
  totalElement.textContent = `${totalPoints} / 100 points${valid ? '' : ' · adjust to save'}`
  totalElement.classList.toggle('valid', valid)
}

function drawFormatEditor() {
  const list = $('#criteria-list')
  if (!list || !state) return
  if (!formatDraft) formatDraft = structuredClone(gameFormat(formatGame))
  $('#format-game').value = String(formatGame)
  const criteria = activeFormatDraft()
  list.innerHTML = criteria.map((criterion) => `<div class="criteria-row" data-criterion-id="${esc(criterion.id)}"><label><span>Category name</span><input type="text" maxlength="80" data-format-label value="${esc(criterion.label)}" aria-label="Category name"></label><label><span>Maximum points</span><input type="number" min="1" max="100" step="1" inputmode="numeric" data-format-max value="${esc(criterion.max)}" aria-label="Maximum points"></label><button class="criteria-remove" type="button" data-remove-criterion="${esc(criterion.id)}" aria-label="Remove ${esc(criterion.label)}">×</button></div>`).join('')
  list.oninput = () => {
    formatDraft = $$('.criteria-row').map((row) => ({
      id: row.dataset.criterionId,
      label: row.querySelector('[data-format-label]').value,
      max: Number(row.querySelector('[data-format-max]').value),
    }))
    renderFormatTotal()
  }
  list.onclick = (event) => {
    const button = event.target.closest('[data-remove-criterion]')
    if (!button) return
    formatDraft = activeFormatDraft().filter((criterion) => criterion.id !== button.dataset.removeCriterion)
    drawFormatEditor()
  }
  renderFormatTotal()
}

function updateSelectedCoordinator(value) {
  const selected = (state?.coordinators || []).includes(value) ? value : ''
  if (selected) sessionStorage.setItem('crew-name', selected)
  else sessionStorage.removeItem('crew-name')
  $('#crew-name-label').textContent = selected || 'Coordinator'
  if ($('#crew-name') && $('#crew-name').value !== selected) $('#crew-name').value = selected
  if ($('#entry-by') && $('#entry-by').value !== selected) $('#entry-by').value = selected
}

$('#crew-name')?.addEventListener('change', (event) => updateSelectedCoordinator(event.target.value))
$('#format-game')?.addEventListener('change', (event) => {
  formatGame = Number(event.target.value)
  formatDraft = null
  drawFormatEditor()
})
$('#add-criterion')?.addEventListener('click', () => {
  const criteria = activeFormatDraft()
  criteria.push({ id: `custom-${Date.now().toString(36)}`, label: 'New category', max: 1 })
  formatDraft = criteria
  drawFormatEditor()
})
$('#save-format')?.addEventListener('click', async () => {
  const criteria = $$('.criteria-row').map((row) => ({
    id: row.dataset.criterionId,
    label: row.querySelector('[data-format-label]').value.trim(),
    max: Number(row.querySelector('[data-format-max]').value),
  }))
  const old = gameFormat(formatGame)
  const changed = JSON.stringify(criteria) !== JSON.stringify(old)
  const existingScores = state.scores.filter((item) => item.game === formatGame).length
  if (changed && existingScores && !window.confirm(`Changing ${games[formatGame]} criteria will clear its ${existingScores} existing score${existingScores === 1 ? '' : 's'}. Continue?`)) return
  try {
    const result = await api(`/api/score-formats/${formatGame}`, { method: 'PUT', body: JSON.stringify({ criteria }) })
    formatDraft = null
    await refresh()
    toast(result.changed ? `Score format saved${result.cleared ? ` · ${result.cleared} scores cleared` : ''}` : 'Score format unchanged')
  } catch (error) {
    toast(error.message)
  }
})
$('#save-teams')?.addEventListener('click', async () => {
  try {
    await api('/api/config', { method: 'PUT', body: JSON.stringify({ teams: Number($('#team-setting').value) }) })
    toast('Team count updated')
    await refresh()
  } catch (error) {
    toast(error.message)
  }
})
$('#rank-toggle')?.addEventListener('change', async (event) => {
  try {
    await api('/api/config', { method: 'PUT', body: JSON.stringify({ ranked: event.target.checked }) })
    toast(event.target.checked ? 'Rankings revealed' : 'Rankings hidden')
    await refresh()
  } catch (error) {
    toast(error.message)
  }
})
$('#add-coordinator')?.addEventListener('submit', async (event) => {
  event.preventDefault()
  try {
    await api('/api/coordinators', { method: 'POST', body: JSON.stringify({ name: $('#coordinator-input').value }) })
    $('#coordinator-input').value = ''
    await refresh()
    toast('Coordinator added')
  } catch (error) {
    toast(error.message)
  }
})
$('#csv-open')?.addEventListener('click', () => $('#csv-dialog').showModal())
$('#csv-file')?.addEventListener('change', async (event) => {
  const file = event.target.files[0]
  if (!file) return
  try {
    const preview = await api('/api/csv/preview', { method: 'POST', body: JSON.stringify({ csv: await file.text() }) })
    csvRows = preview.rows
    $('#csv-preview').innerHTML = `<b>${csvRows.length} scores ready</b><p>${preview.skipped.length} skipped${preview.duplicates ? ` · ${preview.duplicates} duplicate rows (last score wins)` : ''}</p>${preview.skipped.length ? `<ul>${preview.skipped.map((item) => `<li>${esc(item.row)} — ${esc(item.reason)}</li>`).join('')}</ul>` : ''}`
    $('#csv-apply').classList.toggle('hidden', !csvRows.length)
  } catch (error) {
    toast(error.message)
  }
})
$('#csv-apply')?.addEventListener('click', async () => {
  const by = sessionStorage.getItem('crew-name')
  if (!by) {
    toast('Enter your name before applying scores')
    return
  }
  try {
    await api('/api/scores/bulk', { method: 'POST', body: JSON.stringify({ game: Number($('#csv-game').value), rows: csvRows, by }) })
    $('#csv-dialog').close()
    toast(`${csvRows.length} scores imported`)
    await refresh()
  } catch (error) {
    toast(error.message)
  }
})

if (document.body.dataset.view === 'crew') showLogin()
refresh()
initStream()
setInterval(() => {
  if (state && $('#latest-time') && state.latest) $('#latest-time').textContent = fmtAgo(state.latest.at)
}, 15000)
