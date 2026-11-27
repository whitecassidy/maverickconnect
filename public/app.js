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
  3: [{ id: 'score-awarded', label: 'Points Awarded', max: 200 }],
}

let state = null
let activeGame = 0
let pin = ''
let role = 'coordinator'
let adminMode = false
let csvRows = []
let formatGame = 1
let formatDraft = null
let displayHistory = null
let displayHistoryView = null
let revealTopTen = false
let momentTimer = null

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
const maximum = (game) => game === 0
  ? [1, 2, 3].reduce((sum, round) => sum + gameFormat(round).reduce((roundTotal, criterion) => roundTotal + criterion.max, 0), 0)
  : gameFormat(game).reduce((sum, criterion) => sum + criterion.max, 0)
const name = (team) => state.names[team] || `Team ${team}`
const teamIcon = (team) => ['✦', '✧', '◆', '◇', '●', '○', '■', '□', '▲', '△', '▼', '▽', '⬟', '⬢', '⬡', '⬠', '⬣', '⬤', '◈', '◉', '⊙', '⊚', '⊕', '⊗', '⊛', '⌖', '⌘', '✣', '✳', '✴'][(team - 1) % 30]
const fmtAgo = (at) => {
  if (!at) return '—'
  const seconds = Math.max(0, Math.floor((Date.now() - at) / 1000))
  return seconds < 60 ? `${seconds}s ago` : seconds < 3600 ? `${Math.floor(seconds / 60)}m ago` : `${Math.floor(seconds / 3600)}h ago`
}

async function api(url, options = {}) {
  const headers = { 'Content-Type': 'application/json', ...(options.headers || {}) }
  if (pin) headers['x-pin'] = pin
  const coordinator = sessionStorage.getItem('crew-coordinator')
  if (coordinator) headers['x-coordinator'] = coordinator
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
  return `<div class="criteria-detail" style="--criteria-count:${gameFormat(game).length}">${gameFormat(game).map((criterion) => {
    const value = Number(values[criterion.id] || 0)
    return `<span class="criterion-pill"><span>${esc(criterion.label)}</span><b>${value}</b></span>`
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
  $('.tab-count').textContent = maximum(0)
  $('#scores-in').textContent = `${state.scores.length} / ${state.teams * 3}`
  $('#score-progress').style.width = `${Math.min(100, state.scores.length / (state.teams * 3) * 100)}%`
  $('#ranking-banner').classList.toggle('hidden', state.ranked)
  $('#scores-heading').textContent = activeGame ? `${games[activeGame].toUpperCase()} · MARKS` : 'ROUND SCORES'
  $('#total-heading').textContent = activeGame ? 'ROUND TOTAL' : 'TOTAL'
  $('.board-section').classList.toggle('is-round-view', Boolean(activeGame))

  let data = standings()
  if (!state.ranked) data = data.sort((a, b) => a.team - b.team)
  const viewKey = `${activeGame}:${state.ranked}`
  const canCompare = displayHistory && displayHistoryView === viewKey
  const podium = $('#podium')
  podium.replaceChildren()
  if (state.ranked && activeGame === 0) {
    const leaders = data.filter((item) => item.score !== null).slice(0, 3)
    const order = [leaders[1], leaders[0], leaders[2]]
    podium.innerHTML = order.map((item, index) => item ? `<article class="podium-card place-${index === 0 ? 'silver' : index === 1 ? 'gold' : 'bronze'}"><span class="podium-place">${index === 0 ? '02' : index === 1 ? '01' : '03'} <i>${index === 0 ? 'SILVER' : index === 1 ? 'FIRST PLACE' : 'BRONZE'}</i></span><span class="podium-avatar" aria-hidden="true">${teamIcon(item.team)}</span><b>${esc(name(item.team))}</b><strong>${item.score}<small> PTS</small></strong><span class="podium-base"></span></article>` : '').join('')
  }

  const list = $('#leaderboard')
  const compact = window.matchMedia('(max-width: 760px)').matches
  const columns = Math.max(1, Math.min(compact ? 2 : 3, Math.floor(window.innerWidth / (compact ? 180 : 270))))
  list.style.setProperty('--board-columns', columns)
  list.style.setProperty('--board-rows', Math.ceil(state.teams / columns))
  list.innerHTML = data.map((item, index) => {
    const rank = item.score === null ? '—' : index && item.score === data[index - 1].score ? data[index - 1].rank : index + 1
    item.rank = rank
    const previous = canCompare ? displayHistory.get(item.team) : null
    const motionClass = !canCompare
      ? ' is-entering'
      : previous && previous.score !== item.score && item.score !== null
        ? ' is-score-updated'
        : previous && previous.rank !== rank
          ? ' is-rank-changed'
          : ''
    const max = maximum(activeGame)
    const scoreContent = activeGame
      ? renderCriteriaBreakdown(item.team, activeGame)
      : `<div class="score-chips">${scoreChips(item.team)}</div>`
    const revealClass = state.ranked && Number(rank) <= 10 ? ` reveal-rank reveal-${Number(rank)}` : ''
    return `<article class="team-row${motionClass}${revealClass}" data-team="${item.team}" style="--row-index:${Math.min(index, 12)}"><div class="team-identity"><span class="rank-number ${rank <= 3 && state.ranked ? 'rank-top' : ''}">${state.ranked ? rank : String(item.team).padStart(2, '0')}</span><span class="team-avatar" aria-hidden="true">${teamIcon(item.team)}</span><span><b>${esc(name(item.team))}</b></span></div><div class="team-scores ${activeGame ? 'is-round' : ''}">${scoreContent}<div class="team-progress"><span style="width:${Math.min(100, (item.score || 0) / max * 100)}%"></span></div></div><strong class="team-total ${item.score === null ? 'muted' : ''}">${item.score === null ? '—' : item.score}${activeGame ? '' : `<small> / ${max} marks</small>`}</strong></article>`
  }).join('') || '<p class="empty-state">Waiting for the teams to take the floor.</p>'
  displayHistory = new Map(data.map((item) => [item.team, { score: item.score, rank: item.rank }]))
  displayHistoryView = viewKey
  if (revealTopTen) {
    list.classList.add('is-ranking-reveal')
    setTimeout(() => list.classList.remove('is-ranking-reveal'), 2600)
    revealTopTen = false
  }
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
    coordinatorSelect.disabled = role !== 'admin' || !(state.coordinators || []).length
  }
  $('#crew-name-label').textContent = activeCoordinator || 'Coordinator'
  $('#score-format-tools')?.classList.toggle('hidden', role !== 'admin')

  const visibleTeams = state.teamIds || Array.from({ length: state.teams }, (_, index) => index + 1)
  const visibleTeamSet = new Set(visibleTeams)
  const visibleScores = state.scores.filter((item) => !activeGame || item.game === activeGame)
  $('#crew-scores-in').textContent = activeGame
    ? `${visibleScores.length} / ${visibleTeams.length} SCORES`
    : `${visibleScores.length} / ${visibleTeams.length * 3} SCORES`
  const board = $('.crew-table-wrap')
  board.classList.toggle('is-round', Boolean(activeGame))
  const visibleGames = activeGame ? [activeGame] : [1, 2, 3]
  $('.crew-table-head').innerHTML = `<span>RANK · TEAM</span>${visibleGames.map((game) => `<span>${games[game].toUpperCase()}</span>`).join('')}<span>OVERALL</span>`

  const rows = visibleTeams.map((team) => {
    const roundScore = activeGame ? scoreFor(team, activeGame) : total(team)
    const hasScore = activeGame
      ? scoreFor(team, activeGame) !== null
      : [1, 2, 3].some((game) => scoreFor(team, game) !== null)
    return { team, roundScore, hasScore }
  }).sort((a, b) => Number(b.hasScore) - Number(a.hasScore) || (b.roundScore || 0) - (a.roundScore || 0) || a.team - b.team)

  $('#crew-table').innerHTML = rows.length ? rows.map(({ team, hasScore }, index) => `<div class="crew-table-row"><button class="crew-team" data-team="${team}"><span class="crew-rank">${hasScore ? String(index + 1).padStart(2, '0') : '—'}</span><b>${esc(name(team))}</b></button>${visibleGames.map((game) => {
    const item = key(team, game)
    return `<button class="crew-score ${item ? 'has-score' : 'pending-score'}" data-team="${team}" data-game="${game}">${item ? Number(item.score).toFixed(0) : 'Pending'}${item ? '<span> pts</span>' : ''}</button>`
  }).join('')}<span class="crew-total">${[1, 2, 3].some((game) => scoreFor(team, game) !== null) ? total(team) : '—'}${[1, 2, 3].some((game) => scoreFor(team, game) !== null) ? '<small> pts</small>' : ''}</span></div>`).join('')
    : `<p class="empty-state">${role === 'coordinator' ? 'No teams assigned. Ask an admin to assign teams to your account.' : 'No teams to display.'}</p>`
  $$('.crew-team,.crew-score').forEach((button) => button.onclick = () => openScore(Number(button.dataset.team), Number(button.dataset.game || activeGame || 1)))

  if (state.latest && visibleTeamSet.has(state.latest.team)) {
    $('#latest-copy').textContent = `${name(state.latest.team)} · ${games[state.latest.game]} · ${state.latest.score} pts · ${state.latest.by}`
    $('#latest-time').textContent = fmtAgo(state.latest.at)
  } else {
    $('#latest-copy').textContent = 'No scores entered yet.'
    $('#latest-time').textContent = '—'
  }

  if (role === 'admin') {
    $('#team-setting').value = state.teams
    $('#rank-toggle').checked = state.ranked
    const roster = state.coordinatorRoster || []
    $('#coordinator-list').innerHTML = roster.map((coordinator) => {
      const assignmentText = coordinator.teams.length ? `${coordinator.teams.length} team${coordinator.teams.length === 1 ? '' : 's'} assigned` : 'No teams assigned'
      return `<article class="coordinator-card"><div class="coordinator-card-top"><span><b>${esc(coordinator.name)}</b><small>${coordinator.hasPin ? 'Personal PIN set' : 'Personal PIN required'} · ${assignmentText}</small></span><button class="text-button" type="button" aria-label="Remove ${esc(coordinator.name)}" data-remove="${encodeURIComponent(coordinator.name)}">Remove</button></div><details class="coordinator-access"><summary>Manage PIN and team access</summary><form class="coordinator-access-form" data-coordinator="${encodeURIComponent(coordinator.name)}"><label>Personal PIN<input type="password" inputmode="numeric" minlength="6" maxlength="64" data-access-pin placeholder="${coordinator.hasPin ? 'Leave blank to keep current' : 'Set a PIN with 6+ characters'}" ${coordinator.hasPin ? '' : 'required'}></label><fieldset class="team-assignments"><legend>Assigned teams</legend><div class="assignment-grid">${Array.from({ length: state.teams }, (_, index) => index + 1).map((team) => `<label class="team-assignment"><input type="checkbox" value="${team}" ${coordinator.teams.includes(team) ? 'checked' : ''}><span>${esc(name(team))}</span></label>`).join('')}</div></fieldset><button class="button button-dark button-small" type="submit">Save access</button></form></details></article>`
    }).join('') || '<p class="empty-state">No coordinators added yet.</p>'
    $$('[data-remove]').forEach((button) => button.onclick = async () => {
      try {
        await api(`/api/coordinators/${button.dataset.remove}`, { method: 'DELETE' })
        await refresh()
        toast('Coordinator removed')
      } catch (error) {
        toast(error.message)
      }
    })
    $$('.coordinator-access-form').forEach((form) => form.addEventListener('submit', async (event) => {
      event.preventDefault()
      const teams = [...form.querySelectorAll('.assignment-grid input:checked')].map((input) => Number(input.value))
      try {
        await api(`/api/coordinators/${form.dataset.coordinator}`, {
          method: 'PATCH',
          body: JSON.stringify({ pin: form.querySelector('[data-access-pin]').value, teams }),
        })
        await refresh()
        toast('Coordinator access saved')
      } catch (error) {
        toast(error.message)
      }
    }))
  }
  if (role === 'admin') drawFormatEditor()
}

async function refresh() {
  if (document.body.dataset.view === 'crew' && !pin) return false
  try {
    const wasRanked = state?.ranked
    state = await api('/api/state')
    if (state.ranked && wasRanked === false) revealTopTen = true
    drawDisplay()
    if ($('#admin-tools')) $('#admin-tools').classList.toggle('hidden', role !== 'admin')
    return true
  } catch (error) {
    if (document.body.dataset.view !== 'crew' || $('#login-panel')?.classList.contains('hidden')) toast(error.message)
    return false
  }
}

let displayResizeFrame = 0
window.addEventListener('resize', () => {
  if (document.body.dataset.view !== 'display') return
  cancelAnimationFrame(displayResizeFrame)
  displayResizeFrame = requestAnimationFrame(drawDisplay)
})

function initStream() {
  const connection = $('#connection')
  let refreshing = false
  const update = async () => {
    if (refreshing || document.hidden) return
    refreshing = true
    const connected = document.body.dataset.view === 'crew' && !pin
      ? await api('/api/coordinator-options').then(() => true).catch(() => false)
      : await refresh()
    if (connection) connection.textContent = connected ? 'Live now' : 'Reconnecting'
    document.querySelector('.live-pill')?.classList.toggle('connected', connected)
    refreshing = false
  }
  setInterval(update, 5000)
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) update()
  })
  update()
}

$$('.tab').forEach((button) => button.addEventListener('click', () => {
  $$('.tab').forEach((tab) => {
    const selected = tab === button
    tab.classList.toggle('active', selected)
    tab.setAttribute('aria-pressed', String(selected))
  })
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
  const coordinatorLogin = $('#coordinator-login')
  let coordinatorAccountsReady = false
  api('/api/coordinator-options').then(({ coordinators }) => {
    coordinatorAccountsReady = coordinators.length > 0
    coordinatorLogin.innerHTML = coordinators.length
      ? `<option value="" selected disabled>Select your name</option>${coordinators.map((coordinator) => `<option value="${esc(coordinator)}">${esc(coordinator)}</option>`).join('')}`
      : '<option value="" selected disabled>No coordinator accounts ready</option>'
    coordinatorLogin.disabled = !coordinators.length
    $('#login-copy').textContent = coordinators.length
      ? 'Choose your coordinator account and enter its personal PIN.'
      : 'No coordinator accounts are ready. Ask an admin to set a personal PIN and assign your teams.'
  }).catch(() => {
    coordinatorLogin.innerHTML = '<option value="" selected disabled>Coordinator list unavailable</option>'
    coordinatorLogin.disabled = true
    $('#login-copy').textContent = 'Coordinator accounts could not be loaded. Ask an admin to check the scoring service.'
  })

  $('#login-form').onsubmit = async (event) => {
    event.preventDefault()
    const error = $('#login-error')
    try {
      const enteredPin = $('#pin-input').value
      const data = await api('/api/login', {
        method: 'POST',
        body: JSON.stringify({
          pin: enteredPin,
          email: adminMode ? $('#admin-email').value : undefined,
          coordinator: adminMode ? undefined : coordinatorLogin.value,
        }),
      })
      pin = enteredPin
      role = data.role
      sessionStorage.setItem('crew-pin', pin)
      sessionStorage.setItem('crew-role', role)
      if (role === 'coordinator') {
        sessionStorage.setItem('crew-coordinator', data.coordinator)
        sessionStorage.setItem('crew-name', data.coordinator)
      } else {
        sessionStorage.removeItem('crew-coordinator')
      }
      $('#login-panel').classList.add('hidden')
      $('#console').classList.remove('hidden')
      $('#crew-user').classList.remove('hidden')
      $('#role-label').textContent = role === 'admin' ? 'EVENT ADMIN' : 'COORDINATOR'
      $('#admin-tools').classList.toggle('hidden', role !== 'admin')
      $('#score-format-tools').classList.toggle('hidden', role !== 'admin')
      $('#crew-name-label').textContent = sessionStorage.getItem('crew-name') || 'Coordinator'
      await refresh()
    } catch (loginError) {
      error.textContent = loginError.message
    }
  }

  $('#admin-mode').onclick = () => {
    adminMode = !adminMode
    $('#email-wrap').classList.toggle('hidden', !adminMode)
    $('#coordinator-login-wrap').classList.toggle('hidden', adminMode)
    $('#admin-email').required = adminMode
    coordinatorLogin.required = !adminMode
    $('#pin-label').firstChild.textContent = adminMode ? 'Administrator PIN' : 'Coordinator PIN'
    $('#login-heading').textContent = adminMode ? 'Administrator sign in.' : 'Coordinator sign in.'
    $('#login-copy').textContent = adminMode
      ? 'Use your administrator email and PIN to manage coordinator access.'
      : coordinatorAccountsReady
        ? 'Choose your coordinator account and enter its personal PIN.'
        : 'No coordinator accounts are ready. Ask an admin to set a personal PIN and assign your teams.'
    $('#admin-mode').textContent = adminMode ? 'Coordinator sign in' : 'Administrator sign in'
    $('#login-error').textContent = ''
  }
  $('#logout').onclick = () => {
    sessionStorage.removeItem('crew-pin')
    sessionStorage.removeItem('crew-role')
    sessionStorage.removeItem('crew-coordinator')
    sessionStorage.removeItem('crew-name')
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
      $('#score-format-tools').classList.toggle('hidden', role !== 'admin')
      $('#role-label').textContent = role === 'admin' ? 'EVENT ADMIN' : 'COORDINATOR'
      refresh()
    }).catch(() => {
      sessionStorage.removeItem('crew-pin')
      sessionStorage.removeItem('crew-role')
      sessionStorage.removeItem('crew-coordinator')
      sessionStorage.removeItem('crew-name')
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
  const entryOptions = role === 'admin' && !hasCoordinators
    ? '<option value="Admin" selected>Event Admin</option>'
    : coordinatorOptions(selectedCoordinator)
  const entryDisabled = role === 'admin' && hasCoordinators ? '' : 'disabled'
  html += `<div class="live-calculation"><span>Calculated score</span><strong id="calc-score">${old ? old.score : '0'}<small> / ${maximum(game)}</small></strong></div><label>Your name<select id="entry-by" ${entryDisabled}>${entryOptions}</select></label><p id="score-error" class="form-error"></p><div class="modal-actions"><button id="save-score" class="button button-dark" type="button">Save score <span>→</span></button>${old ? '<button id="clear-score" class="button button-light" type="button">Clear score</button>' : ''}</div>`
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
  const expectedTotal = formatGame === 3 ? 200 : 100
  const valid = totalPoints === expectedTotal && criteria.length > 0 && criteria.every((criterion) => String(criterion.label || '').trim() && Number(criterion.max) > 0)
  const totalElement = $('#criteria-total')
  if (!totalElement) return
  totalElement.textContent = `${totalPoints} / ${expectedTotal} points${valid ? '' : ' · adjust to save'}`
  totalElement.classList.toggle('valid', valid)
}

function drawFormatEditor() {
  const list = $('#criteria-list')
  if (!list || !state) return
  if (!formatDraft) formatDraft = structuredClone(gameFormat(formatGame))
  $('#format-game').value = String(formatGame)
  const criteria = activeFormatDraft()
  list.innerHTML = criteria.map((criterion) => `<div class="criteria-row" data-criterion-id="${esc(criterion.id)}"><label><span>Category name</span><input type="text" maxlength="80" data-format-label value="${esc(criterion.label)}" aria-label="Category name"></label><label><span>Maximum points</span><input type="number" min="1" max="${formatGame === 3 ? 200 : 100}" step="1" inputmode="numeric" data-format-max value="${esc(criterion.max)}" aria-label="Maximum points"></label><button class="criteria-remove" type="button" data-remove-criterion="${esc(criterion.id)}" aria-label="Remove ${esc(criterion.label)}">×</button></div>`).join('')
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
$('#reset-scores')?.addEventListener('click', async () => {
  const scoreCount = state?.scores?.length || 0
  if (!scoreCount || !window.confirm(`Reset all ${scoreCount} team scores across every round? This cannot be undone.`)) return
  try {
    const result = await api('/api/scores', { method: 'DELETE' })
    await refresh()
    toast(`${result.cleared} team scores reset`)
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
    await api('/api/coordinators', {
      method: 'POST',
      body: JSON.stringify({ name: $('#coordinator-input').value, pin: $('#coordinator-pin').value }),
    })
    $('#coordinator-input').value = ''
    $('#coordinator-pin').value = ''
    await refresh()
    toast('Coordinator added · assign teams to enable sign-in')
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
  const by = sessionStorage.getItem('crew-name') || (role === 'admin' ? 'Admin' : '')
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
initStream()
setInterval(() => {
  if (state && $('#latest-time') && state.latest) $('#latest-time').textContent = fmtAgo(state.latest.at)
}, 15000)

const teamMoments = [
  'Small wins build great teams.',
  'Quick quiz: which round rewards the sharpest eye?',
  'Great teams make every point count.',
  'Take a breath. Trust your teammates. Play on.',
  'Every score tells part of the story.',
]
let momentIndex = 0
if ($('#moment-copy')) {
  momentTimer = setInterval(() => {
    const moment = $('#moment-copy')
    moment.classList.add('is-changing')
    setTimeout(() => {
      momentIndex = (momentIndex + 1) % teamMoments.length
      moment.textContent = teamMoments[momentIndex]
      moment.classList.remove('is-changing')
    }, 280)
  }, 7000)
}
