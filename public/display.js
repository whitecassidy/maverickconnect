/* Maverick Connect IQ — projector display.
 * Renders the board built server-side by leaderboard.js (GET /api/board).
 * The browser never receives scores for unrevealed rounds, and never computes
 * rankings itself: ranks, ties and gaps all come from the server standings. */
(() => {
  'use strict'

  const POLL_MS = 3000
  const STALE_MS = 15000
  const REVEAL_CUE_WINDOW = 20000
  const CHAMPION_CUE_WINDOW = 60000
  const ROUND_KEYS = [1, 2, 3]

  const $ = (selector) => document.querySelector(selector)
  const $$ = (selector) => [...document.querySelectorAll(selector)]
  const el = (tag, className, text) => {
    const node = document.createElement(tag)
    if (className) node.className = className
    if (text !== undefined) node.textContent = text
    return node
  }
  const pad = (value) => String(value).padStart(2, '0')
  const store = {
    get(key, fallback) {
      try {
        const value = sessionStorage.getItem(`mci-${key}`)
        return value === null ? fallback : JSON.parse(value)
      } catch {
        return fallback
      }
    },
    set(key, value) {
      try { sessionStorage.setItem(`mci-${key}`, JSON.stringify(value)) } catch { /* storage unavailable */ }
    },
  }
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)')
  const ago = (ms) => {
    const seconds = Math.max(0, Math.floor(ms / 1000))
    if (seconds < 60) return `${seconds}S AGO`
    if (seconds < 3600) return `${Math.floor(seconds / 60)}M AGO`
    return `${Math.floor(seconds / 3600)}H AGO`
  }

  // ---------- state ----------
  let board = null
  let lastSignature = ''
  let lastOkAt = 0
  let clockOffset = 0
  let countdownActive = false
  let pendingBoard = null
  let mode = store.get('mode', null)
  let lastServerMode = store.get('server-mode', null)
  let scope = store.get('scope', 'overall')
  const seen = store.get('seen', { reveal: 0, champion: 0 })
  let rankMemory = store.get('ranks', {})
  let revealRankingOnNextRender = false

  const motionOn = () => !reducedMotion.matches && board?.settings?.animations !== false
  const serverNow = () => Date.now() + clockOffset
  const teamById = () => new Map((board?.teams || []).map((team) => [team.team, team]))

  // ---------- number animation ----------
  const running = new WeakMap()
  function setNumber(node, value, { scramble = false, from = null } = {}) {
    cancelAnimationFrame(running.get(node) || 0)
    const target = Math.round(Number(value))
    if (!motionOn()) {
      node.textContent = String(target)
      return
    }
    const start = performance.now()
    const scrambleFor = scramble ? 520 : 0
    const countFor = 720
    const origin = from === null ? 0 : Number(from)
    const digits = Math.max(String(target).length, 1)
    const step = (time) => {
      const elapsed = time - start
      if (elapsed < scrambleFor) {
        node.textContent = Array.from({ length: digits }, () => Math.floor(Math.random() * 10)).join('')
        node.dataset.scrambling = 'true'
      } else {
        delete node.dataset.scrambling
        const t = Math.min(1, (elapsed - scrambleFor) / countFor)
        const eased = 1 - Math.pow(1 - t, 3)
        node.textContent = String(Math.round(origin + (target - origin) * eased))
        if (t >= 1) return
      }
      running.set(node, requestAnimationFrame(step))
    }
    running.set(node, requestAnimationFrame(step))
  }

  // ---------- shared fragments ----------
  const LOCK_SVG = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4.5 7V5a3.5 3.5 0 0 1 7 0v2" fill="none" stroke="currentColor" stroke-width="1.6"/><rect x="3" y="7" width="10" height="7.5" rx="1.5" fill="currentColor"/></svg>'
  function signal() {
    const node = el('span', 'signal')
    node.setAttribute('aria-hidden', 'true')
    for (let i = 0; i < 4; i += 1) node.append(el('i'))
    return node
  }
  function redaction() {
    const node = el('span', 'redact')
    node.setAttribute('aria-hidden', 'true')
    node.innerHTML = `${LOCK_SVG}<i></i>`
    return node
  }
  function roundPhrase(team, game) {
    const round = team.rounds[game]
    if (round.status === 'revealed') return `Round ${game} score ${round.score}`
    if (round.status === 'hidden') return `Round ${game} submitted, classified`
    return `Round ${game} awaiting submission`
  }
  function movementNode(scopeKey, teamId) {
    const move = rankMemory[scopeKey]?.moves?.[teamId]
    const node = el('span', 'move')
    if (move === undefined) return node
    if (move === 'new') {
      node.classList.add('is-new')
      node.textContent = 'NEW'
      node.setAttribute('aria-label', 'new entry')
    } else if (move > 0) {
      node.classList.add('is-up')
      node.textContent = `▲${move}`
      node.setAttribute('aria-label', `up ${move}`)
    } else if (move < 0) {
      node.classList.add('is-down')
      node.textContent = `▼${-move}`
      node.setAttribute('aria-label', `down ${-move}`)
    } else {
      node.classList.add('is-same')
      node.textContent = '–'
      node.setAttribute('aria-label', 'unchanged')
    }
    return node
  }

  // ---------- rank movement memory (from real, observed standings only) ----------
  function updateMovement(data) {
    if (!data.settings.ranking || !data.standings) {
      rankMemory = {}
      store.set('ranks', rankMemory)
      return
    }
    for (const scopeKey of ['overall', ...ROUND_KEYS.map(String)]) {
      const entries = data.standings[scopeKey] || []
      const ranks = Object.fromEntries(entries.map((entry) => [entry.team, entry.rank]))
      const memory = rankMemory[scopeKey]
      if (!entries.length) {
        delete rankMemory[scopeKey]
        continue
      }
      if (!memory) {
        rankMemory[scopeKey] = { ranks, moves: {} }
        continue
      }
      if (JSON.stringify(memory.ranks) === JSON.stringify(ranks)) continue
      const hadAny = Object.keys(memory.ranks).length > 0
      const moves = {}
      for (const entry of entries) {
        const before = memory.ranks[entry.team]
        if (before === undefined) {
          if (hadAny) moves[entry.team] = 'new'
        } else {
          moves[entry.team] = before - entry.rank
        }
      }
      rankMemory[scopeKey] = { ranks, moves }
    }
    store.set('ranks', rankMemory)
  }

  // ---------- header / strip ----------
  function renderBar() {
    const { stats, currentRound } = board
    $('#stat-teams').textContent = stats.teams
    $('#stat-submitted').textContent = `${stats.submitted}/${stats.possible}`
    $('#stat-revealed').textContent = `${stats.revealed}/${stats.possible}`
    if (currentRound) {
      $('#stat-round').textContent = `R${currentRound.game} · ${currentRound.name.toUpperCase()}`
      $('#stat-round-bar').style.width = `${Math.min(100, (currentRound.submitted / Math.max(1, stats.teams)) * 100)}%`
    } else {
      $('#stat-round').textContent = 'NOT STARTED'
      $('#stat-round-bar').style.width = '0%'
    }
    $$('.mode-btn').forEach((button) => button.setAttribute('aria-pressed', String(button.dataset.mode === mode)))
    document.body.dataset.mode = mode
  }

  function stateMessage() {
    const { ranking, revealedRounds } = board.settings
    const any = revealedRounds.length > 0
    const partial = any && revealedRounds.length < ROUND_KEYS.length
    if (!ranking && !any) return { tone: 'sealed', text: 'SCORES CLASSIFIED · RANKINGS SEALED' }
    if (!ranking) return { tone: 'live', text: partial ? `SCORES LIVE FOR ${revealedRounds.map((round) => `R${round}`).join(' · ')} · RANKINGS SEALED` : 'SCORES LIVE · RANKINGS SEALED' }
    if (!any) return { tone: 'suspense', text: 'RANKINGS LOCKED IN · AWAITING SCORE DECRYPTION' }
    return { tone: 'ranked', text: partial ? `STANDINGS LIVE · BASED ON ${revealedRounds.map((round) => `R${round}`).join(' + ')}` : 'STANDINGS LIVE · ALL ROUNDS REVEALED' }
  }

  function renderStrip() {
    const message = stateMessage()
    const state = $('#strip-state')
    state.dataset.tone = message.tone
    state.textContent = message.text
    const wrap = $('#strip-rounds')
    wrap.replaceChildren(...board.rounds.map((round) => {
      const chip = el('span', 'round-chip')
      chip.dataset.status = round.revealed ? 'revealed' : round.submitted ? 'hidden' : 'pending'
      if (board.currentRound?.game === round.game) chip.classList.add('is-current')
      chip.append(el('b', '', `R${round.game}`), el('span', 'round-chip-name', round.name.toUpperCase()), el('span', 'round-chip-count', `${round.submitted}/${board.stats.teams}`), el('i', '', round.revealed ? 'REVEALED' : round.submitted ? 'CLASSIFIED' : 'PENDING'))
      return chip
    }))
    $('#scope-switch').hidden = mode !== 'ranked' || !board.settings.ranking
    $$('.scope-btn').forEach((button) => {
      button.setAttribute('aria-pressed', String(button.dataset.scope === scope))
      const game = Number(button.dataset.scope)
      button.disabled = Boolean(game) && !board.settings.revealedRounds.includes(game)
    })
  }

  // ---------- LIVE SCOREBOARD ----------
  const cards = new Map()

  function createCard(teamId) {
    const card = el('article', 'card')
    card.dataset.team = teamId
    const head = el('header', 'card-head')
    const num = el('span', 'card-num', pad(teamId))
    const name = el('b', 'card-name')
    const rank = el('span', 'card-rank')
    head.append(num, name, rank)
    const body = el('div', 'card-body')
    const cells = ROUND_KEYS.map((game) => {
      const cell = el('div', 'cell')
      cell.dataset.game = game
      const label = el('span', 'cell-label', `R${game}`)
      const value = el('span', 'cell-value')
      cell.append(label, value)
      return cell
    })
    const cellWrap = el('div', 'cells')
    cellWrap.append(...cells)
    const totalWrap = el('div', 'card-total')
    const totalLabel = el('span', 'cell-label', 'TOTAL')
    const totalValue = el('strong', 'total-value')
    totalWrap.append(totalLabel, totalValue)
    body.append(cellWrap, totalWrap)
    const scan = el('div', 'card-scan')
    scan.setAttribute('aria-hidden', 'true')
    const radar = el('span', 'radar radar-sm')
    radar.append(el('i'))
    scan.append(radar, el('span', 'scan-copy', 'ESTABLISHING CONNECTION…'))
    card.append(head, body, scan)
    const record = { card, name, rank, cells, totalValue, sig: '', statuses: {}, scores: {}, total: null }
    cards.set(teamId, record)
    return record
  }

  function updateCard(record, team, overallEntry, index) {
    const ranking = board.settings.ranking
    const sig = JSON.stringify([team, overallEntry, ranking, rankMemory.overall?.moves?.[team.team]])
    if (record.sig === sig) return
    record.sig = sig
    const firstRender = !record.rendered
    record.rendered = true
    const { card } = record
    card.style.setProperty('--i', index)
    card.dataset.state = team.submittedCount === 0 ? 'idle' : team.submittedCount === ROUND_KEYS.length ? 'complete' : 'active'
    card.classList.toggle('is-leader', Boolean(ranking && overallEntry?.rank === 1))
    record.name.textContent = team.name

    if (ranking && overallEntry) {
      record.rank.hidden = false
      record.rank.replaceChildren(el('span', '', `${overallEntry.tied ? '=' : '#'}${overallEntry.rank}`), movementNode('overall', team.team))
      record.rank.dataset.place = overallEntry.rank <= 3 ? overallEntry.rank : ''
    } else {
      record.rank.hidden = true
      record.rank.replaceChildren()
    }

    ROUND_KEYS.forEach((game, cellIndex) => {
      const cell = record.cells[cellIndex]
      const round = team.rounds[game]
      const before = record.statuses[game]
      const value = cell.querySelector('.cell-value')
      if (before !== round.status) {
        cell.dataset.status = round.status
        value.replaceChildren()
        if (round.status === 'pending') value.append(signal())
        if (round.status === 'hidden') value.append(redaction())
        if (round.status === 'revealed') {
          const number = el('span', 'num')
          value.append(number)
          const decrypt = before === 'hidden' || before === 'pending'
          setNumber(number, round.score, { scramble: decrypt && before !== undefined })
          if (before !== undefined && motionOn()) flash(cell, 'is-decrypted')
        }
      } else if (round.status === 'revealed' && record.scores[game] !== round.score) {
        setNumber(value.querySelector('.num'), round.score, { from: record.scores[game] })
        if (motionOn()) flash(cell, 'is-updated')
      }
      record.statuses[game] = round.status
      record.scores[game] = round.score
    })

    const totalNode = record.totalValue
    if (team.total !== null) {
      let number = totalNode.querySelector('.num')
      if (!number) {
        totalNode.replaceChildren()
        number = el('span', 'num')
        totalNode.append(number)
        setNumber(number, team.total, { scramble: !firstRender })
      } else if (record.total !== team.total) {
        setNumber(number, team.total, { from: record.total })
        if (motionOn()) flash(totalNode, 'is-updated')
      }
      totalNode.querySelector('.total-lock')?.remove()
      if (team.hiddenCount) {
        const lock = el('span', 'total-lock')
        lock.innerHTML = LOCK_SVG
        lock.title = 'More points classified'
        totalNode.append(lock)
      }
      totalNode.dataset.status = 'revealed'
    } else {
      totalNode.replaceChildren(team.hiddenCount ? el('span', 'classified-tag', 'CLASSIFIED') : el('span', 'dash', '—'))
      totalNode.dataset.status = team.hiddenCount ? 'hidden' : 'pending'
    }
    record.total = team.total

    const label = [`${team.name}`]
    if (ranking && overallEntry) label.push(`rank ${overallEntry.rank}${overallEntry.tied ? ' (tied)' : ''}`)
    label.push(...ROUND_KEYS.map((game) => roundPhrase(team, game)))
    label.push(team.total !== null ? `revealed total ${team.total}` : team.hiddenCount ? 'total classified' : 'no scores yet')
    card.setAttribute('aria-label', label.join('. '))
  }

  function flash(node, className) {
    node.classList.remove(className)
    void node.offsetWidth
    node.classList.add(className)
    setTimeout(() => node.classList.remove(className), 1600)
  }

  function layoutLive(count) {
    const grid = $('#live-grid')
    if (window.innerWidth < 900 || window.innerHeight < 560) {
      grid.dataset.flow = 'scroll'
      return
    }
    grid.dataset.flow = 'fit'
    const width = grid.clientWidth
    const height = grid.clientHeight
    const gap = parseFloat(getComputedStyle(grid).rowGap) || 10
    let best = { cols: 1, fit: 0 }
    for (let cols = 1; cols <= Math.min(Math.max(count, 1), 10); cols += 1) {
      const rows = Math.ceil(count / cols)
      const cardWidth = (width - gap * (cols - 1)) / cols
      const cardHeight = (height - gap * (rows - 1)) / rows
      const fit = Math.min(cardWidth, cardHeight * 2.6)
      if (fit > best.fit) best = { cols, fit }
    }
    grid.style.setProperty('--cols', best.cols)
    grid.style.setProperty('--rows', Math.ceil(count / best.cols))
  }

  function renderLive() {
    const grid = $('#live-grid')
    const empty = $('#arena-empty')
    const notStarted = board.stats.submitted === 0
    empty.hidden = !notStarted
    grid.hidden = notStarted
    if (notStarted) {
      $('#arena-sub').textContent = board.timer ? `${board.timer.name.toUpperCase()} IS ABOUT TO BEGIN` : 'THE NEXT CHALLENGE BEGINS SOON'
      const roster = $('#arena-roster')
      const names = board.teams.map((team) => team.name).join('|')
      if (roster.dataset.names !== names) {
        roster.dataset.names = names
        roster.replaceChildren(...board.teams.map((team, index) => {
          const chip = el('span', 'roster-chip')
          chip.style.setProperty('--i', index)
          chip.append(el('i', '', pad(team.team)), document.createTextNode(team.name))
          return chip
        }))
      }
      return
    }
    const overall = new Map((board.standings?.overall || []).map((entry) => [entry.team, entry]))
    const ids = new Set(board.teams.map((team) => team.team))
    for (const [teamId, record] of cards) {
      if (!ids.has(teamId)) {
        record.card.remove()
        cards.delete(teamId)
      }
    }
    board.teams.forEach((team, index) => {
      const record = cards.get(team.team) || createCard(team.team)
      if (!record.card.isConnected || grid.children[index] !== record.card) grid.insertBefore(record.card, grid.children[index] || null)
      updateCard(record, team, overall.get(team.team), index)
    })
    layoutLive(board.teams.length)
  }

  // ---------- RANKED LEADERBOARD ----------
  const rows = new Map()

  function miniRounds(team) {
    const wrap = el('span', 'mini-rounds')
    for (const game of ROUND_KEYS) {
      const round = team.rounds[game]
      const chip = el('span', 'mini')
      chip.dataset.status = round.status
      chip.append(el('i', '', `R${game}`))
      if (round.status === 'revealed') chip.append(el('b', '', String(round.score)))
      else if (round.status === 'hidden') {
        const lock = el('b')
        lock.innerHTML = LOCK_SVG
        chip.append(lock)
      } else chip.append(el('b', '', '·'))
      wrap.append(chip)
    }
    return wrap
  }

  function captureRects() {
    const rects = new Map()
    $$('#ranked-list .row, #podium .pod[data-team]').forEach((node) => rects.set(`${node.classList.contains('pod') ? 'p' : 'r'}:${node.dataset.team}`, node.getBoundingClientRect()))
    return rects
  }

  function playFlip(before) {
    if (!motionOn() || !before.size) return
    $$('#ranked-list .row').forEach((node) => {
      const old = before.get(`r:${node.dataset.team}`)
      if (!old) return
      const now = node.getBoundingClientRect()
      const dx = old.left - now.left
      const dy = old.top - now.top
      if (Math.abs(dx) < 1 && Math.abs(dy) < 1) return
      node.animate([{ transform: `translate(${dx}px, ${dy}px)`, zIndex: 2 }, { transform: 'none', zIndex: 2 }], { duration: 760, easing: 'cubic-bezier(.2,.8,.2,1)' })
      flash(node, 'is-moved')
    })
  }

  function podiumCard(place, entry, team, suspense) {
    const card = el('article', `pod pod-${place}`)
    card.dataset.place = place
    const medal = el('div', 'pod-medal')
    medal.append(el('span', 'pod-place', pad(place)), el('span', 'pod-tag', place === 1 ? 'CHAMPION SPOT' : place === 2 ? 'SILVER' : 'BRONZE'))
    card.append(medal)
    if (suspense || !entry) {
      card.classList.add('is-empty')
      card.append(el('b', 'pod-name', suspense ? 'CLASSIFIED' : 'AWAITING CONTENDER'))
      const score = el('strong', 'pod-score')
      score.append(suspense ? redaction() : el('span', 'dash', '—'))
      card.append(score)
      card.setAttribute('aria-label', `Place ${place}: ${suspense ? 'classified' : 'no contender yet'}`)
    } else {
      card.dataset.team = entry.team
      if (entry.rank === 1) card.classList.add('is-leader')
      const tag = medal.querySelector('.pod-tag')
      if (entry.rank === 1) tag.textContent = entry.tied ? 'CO-LEADER' : 'LEADER'
      if (entry.tied) medal.append(el('span', 'tie-tag', 'TIED'))
      medal.append(movementNode(scope, entry.team))
      card.append(el('b', 'pod-name', team.name))
      const score = el('strong', 'pod-score')
      const number = el('span', 'num', String(entry.score))
      score.append(number)
      card.append(score)
      const chaser = board.standings[scope].find((item) => item.score < entry.score)
      const gapText = entry.rank !== 1
        ? `−${entry.gapToLeader} TO LEADER`
        : entry.tied ? 'TIED FOR FIRST' : chaser ? `+${entry.score - chaser.score} CLEAR` : 'IN FRONT'
      card.append(el('span', 'pod-gap', gapText))
      if (scope === 'overall') card.append(miniRounds(team))
      card.setAttribute('aria-label', `Rank ${entry.rank}${entry.tied ? ' tied' : ''}: ${team.name}, ${entry.score} points`)
    }
    const base = el('div', 'pod-base')
    base.setAttribute('aria-hidden', 'true')
    base.append(el('span', '', String(place)))
    card.append(base)
    return card
  }

  function makeRow(team, entry, unrankedStatus) {
    const row = el('div', 'row')
    row.dataset.team = team.team
    const rank = el('span', 'row-rank', entry ? `${entry.tied ? '=' : ''}${entry.rank}` : '—')
    const name = el('b', 'row-name', team.name)
    const total = el('strong', 'row-total')
    const gap = el('span', 'row-gap')
    if (entry) {
      total.textContent = String(entry.score)
      gap.textContent = entry.gapToNext ? `−${entry.gapToNext}` : entry.tied ? 'TIED' : ''
      if (entry.gapToNext) gap.title = `${entry.gapToNext} behind the team above`
      row.setAttribute('aria-label', `Rank ${entry.rank}${entry.tied ? ' tied' : ''}: ${team.name}, ${entry.score} points${entry.gapToNext ? `, ${entry.gapToNext} behind the team above` : ''}`)
    } else {
      row.classList.add('is-unranked')
      total.append(unrankedStatus === 'hidden' ? el('span', 'classified-tag', 'CLASSIFIED') : el('span', 'awaiting-tag', 'AWAITING'))
      row.setAttribute('aria-label', `${team.name}: ${unrankedStatus === 'hidden' ? 'score classified' : 'awaiting score'}, not ranked`)
    }
    row.append(rank, entry ? movementNode(scope, team.team) : el('span', 'move'), name, scope === 'overall' ? miniRounds(team) : el('span'), total, gap)
    return row
  }

  function layoutList(count) {
    const list = $('#ranked-list')
    if (window.innerWidth < 900 || window.innerHeight < 560) {
      list.dataset.flow = 'scroll'
      return
    }
    list.dataset.flow = 'fit'
    const height = list.clientHeight
    const gap = 8
    const rowsFit = Math.max(1, Math.floor((height + gap) / (50 + gap)))
    const cols = Math.max(1, Math.min(3, Math.ceil(count / rowsFit)))
    const rowCount = Math.max(1, Math.ceil(count / cols))
    const rowHeight = Math.min(78, (height - gap * (rowCount - 1)) / rowCount)
    list.style.setProperty('--cols', cols)
    list.style.setProperty('--rows', rowCount)
    list.style.setProperty('--row-h', `${Math.max(40, rowHeight)}px`)
  }

  function renderRanked() {
    const view = $('#ranked-view')
    const sealed = $('#sealed')
    const podium = $('#podium')
    const list = $('#ranked-list')
    const { ranking } = board.settings
    if (!ranking) {
      sealed.hidden = false
      podium.hidden = true
      list.hidden = true
      $('#sealed-sub').textContent = board.stats.submitted
        ? `${board.stats.submitted} of ${board.stats.possible} scores are in. Rankings will be published by the event team.`
        : 'Rankings will be published by the event team once the challenges begin.'
      return
    }
    sealed.hidden = true
    podium.hidden = false
    list.hidden = false
    const scopeKey = scope === 'overall' || board.settings.revealedRounds.includes(Number(scope)) ? scope : 'overall'
    if (scopeKey !== scope) {
      scope = scopeKey
      store.set('scope', scope)
    }
    const entries = board.standings?.[scope] || []
    const teams = teamById()
    const suspense = entries.length === 0
    const before = captureRects()
    view.classList.toggle('is-suspense', suspense)

    const top = [entries[1], entries[0], entries[2]]
    podium.replaceChildren(...[2, 1, 3].map((place, index) => podiumCard(place, top[index], top[index] && teams.get(top[index].team), suspense)))

    const rankedIds = new Set(entries.map((entry) => entry.team))
    const rest = entries.slice(3)
    const unranked = board.teams.filter((team) => !rankedIds.has(team.team))
    const statusFor = (team) => {
      if (scope === 'overall') return team.hiddenCount ? 'hidden' : 'pending'
      return team.rounds[scope].status
    }
    const nodes = [
      ...rest.map((entry) => makeRow(teams.get(entry.team), entry)),
      ...unranked.map((team) => makeRow(team, null, statusFor(team))),
    ]
    nodes.forEach((node, index) => node.style.setProperty('--i', index))
    list.replaceChildren(...nodes)
    rows.clear()
    nodes.forEach((node) => rows.set(Number(node.dataset.team), node))
    layoutList(nodes.length)

    if (revealRankingOnNextRender && motionOn() && !suspense) {
      revealRankingOnNextRender = false
      view.classList.remove('is-revealing')
      void view.offsetWidth
      view.classList.add('is-revealing')
      nodes.slice().reverse().forEach((node, index) => node.style.setProperty('--reveal', index))
      setTimeout(() => view.classList.remove('is-revealing'), 4200)
      announce('Rankings revealed')
    } else {
      playFlip(before)
    }
  }

  // ---------- rendering ----------
  function render() {
    if (!board) return
    document.body.classList.remove('is-loading')
    document.body.classList.toggle('no-motion', !motionOn())
    renderBar()
    renderStrip()
    $('#live-view').hidden = mode !== 'live'
    $('#ranked-view').hidden = mode !== 'ranked'
    if (mode === 'live') renderLive()
    else renderRanked()
  }

  function announce(text) {
    const node = $('#announcer')
    node.textContent = ''
    setTimeout(() => { node.textContent = text }, 50)
  }

  // ---------- data flow ----------
  function commit(data) {
    const previous = board
    board = data
    if (previous && !previous.settings.ranking && data.settings.ranking) revealRankingOnNextRender = true
    if (data.settings.displayMode !== lastServerMode) {
      // The admin changed the projector mode: follow it. A local switch stays
      // in effect until the next admin change.
      if (lastServerMode !== null || !mode) mode = data.settings.displayMode
      lastServerMode = data.settings.displayMode
      store.set('server-mode', lastServerMode)
      store.set('mode', mode)
    }
    if (!mode) mode = data.settings.displayMode
    updateMovement(data)
    const signature = JSON.stringify({ ...data, now: 0 })
    if (signature !== lastSignature || revealRankingOnNextRender) {
      lastSignature = signature
      render()
    }
    handleChampion(data)
    tickTimer()
  }

  function apply(data) {
    const cue = data.cues?.reveal
    if (cue && cue.at > (seen.reveal || 0)) {
      seen.reveal = cue.at
      store.set('seen', seen)
      if (motionOn() && board && data.now - cue.at < REVEAL_CUE_WINDOW) {
        pendingBoard = data
        startRevealCountdown(cue.round, data)
        return
      }
    }
    if (countdownActive) {
      pendingBoard = data
      return
    }
    commit(data)
  }

  async function poll() {
    try {
      const sent = Date.now()
      const response = await fetch('/api/board', { cache: 'no-store', headers: { Accept: 'application/json' } })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      const data = await response.json()
      const received = Date.now()
      clockOffset = data.now - (sent + received) / 2
      lastOkAt = received
      apply(data)
    } catch {
      if (!board) {
        $('#boot-copy').textContent = 'SIGNAL LOST · RETRYING CONNECTION…'
      }
    }
    updateLive()
  }

  function updateLive() {
    const stale = Boolean(lastOkAt) && Date.now() - lastOkAt > STALE_MS
    const connected = Boolean(lastOkAt) && !stale
    document.body.classList.toggle('is-stale', stale)
    $('#live').dataset.state = connected ? 'live' : 'lost'
    $('#live-label').textContent = connected ? 'LIVE' : lastOkAt ? 'SIGNAL LOST' : 'CONNECTING'
    if (stale) $('#live-updated').textContent = `DATA FROM ${ago(Date.now() - lastOkAt)}`
    else if (board?.lastActivityAt) $('#live-updated').textContent = `LAST SCORE ${ago(serverNow() - board.lastActivityAt)}`
    else $('#live-updated').textContent = board ? 'NO SCORES YET' : '—'
  }

  // ---------- reveal countdown ----------
  function startRevealCountdown(round, data) {
    countdownActive = true
    const overlay = $('#countdown')
    const roundInfo = data.rounds[round - 1]
    $('#countdown-kicker').textContent = `DECRYPTING ROUND ${round}`
    $('#countdown-round').textContent = roundInfo ? roundInfo.name.toUpperCase() : ''
    overlay.hidden = false
    let value = 3
    const show = () => {
      const node = $('#countdown-value')
      node.textContent = value > 0 ? String(value) : 'REVEAL'
      node.classList.remove('is-tick')
      void node.offsetWidth
      node.classList.add('is-tick')
      audio.blip(value > 0 ? 660 : 990, value > 0 ? 0.12 : 0.4)
    }
    show()
    const timer = setInterval(() => {
      value -= 1
      if (value >= 0) {
        show()
        return
      }
      clearInterval(timer)
      overlay.hidden = true
      countdownActive = false
      announce(`Round ${round} scores revealed`)
      const latest = pendingBoard || data
      pendingBoard = null
      commit(latest)
    }, 900)
  }

  // ---------- champion ----------
  let championTimer = 0
  let confettiFrame = 0
  function handleChampion(data) {
    const cue = data.cues?.champion
    const overlay = $('#champion')
    if (!cue) {
      if (!overlay.hidden) closeChampion()
      return
    }
    if (cue <= (seen.champion || 0)) return
    seen.champion = cue
    store.set('seen', seen)
    if (data.now - cue > CHAMPION_CUE_WINDOW) return
    const leaders = (data.standings?.overall || []).filter((entry) => entry.rank === 1)
    if (!leaders.length) return
    const teams = teamById()
    $('#champion-title').textContent = leaders.length > 1 ? 'CO-CHAMPIONS' : 'CHAMPIONS'
    $('#champion-name').textContent = leaders.map((entry) => teams.get(entry.team)?.name).join(' · ')
    $('#champion-score').textContent = `${leaders[0].score} POINTS`
    overlay.hidden = false
    announce(`Champions: ${$('#champion-name').textContent}`)
    audio.fanfare()
    if (motionOn()) runConfetti()
    clearTimeout(championTimer)
    championTimer = setTimeout(closeChampion, 30000)
  }
  function closeChampion() {
    $('#champion').hidden = true
    cancelAnimationFrame(confettiFrame)
    clearTimeout(championTimer)
  }
  function runConfetti() {
    const canvas = $('#confetti')
    const context = canvas.getContext('2d')
    const ratio = Math.min(window.devicePixelRatio || 1, 2)
    canvas.width = innerWidth * ratio
    canvas.height = innerHeight * ratio
    context.scale(ratio, ratio)
    const colors = ['#f5b544', '#ffd77a', '#3d8bff', '#8fc2ff', '#ffffff']
    const pieces = Array.from({ length: 180 }, () => ({
      x: Math.random() * innerWidth,
      y: -20 - Math.random() * innerHeight * 0.6,
      w: 6 + Math.random() * 7,
      h: 8 + Math.random() * 10,
      vy: 2 + Math.random() * 3.2,
      vx: -1.2 + Math.random() * 2.4,
      r: Math.random() * Math.PI,
      vr: -0.12 + Math.random() * 0.24,
      c: colors[Math.floor(Math.random() * colors.length)],
    }))
    const started = performance.now()
    const frame = (time) => {
      context.clearRect(0, 0, innerWidth, innerHeight)
      const fade = Math.max(0, 1 - Math.max(0, time - started - 6000) / 2000)
      for (const piece of pieces) {
        piece.x += piece.vx
        piece.y += piece.vy
        piece.r += piece.vr
        if (piece.y > innerHeight + 20 && time - started < 5000) piece.y = -20
        context.save()
        context.globalAlpha = fade
        context.translate(piece.x, piece.y)
        context.rotate(piece.r)
        context.fillStyle = piece.c
        context.fillRect(-piece.w / 2, -piece.h / 2, piece.w, piece.h)
        context.restore()
      }
      if (fade > 0) confettiFrame = requestAnimationFrame(frame)
    }
    confettiFrame = requestAnimationFrame(frame)
  }

  // ---------- audio (Web Audio synthesis, no files) ----------
  const audio = (() => {
    let context = null
    let master = null
    let scheduler = 0
    let nextBeat = 0
    let beatIndex = 0
    const unlocked = () => Boolean(context && context.state === 'running')
    const enabled = () => board?.timerSound !== false
    function unlock() {
      try {
        if (!context) {
          context = new (window.AudioContext || window.webkitAudioContext)()
          master = context.createGain()
          master.gain.value = 0.55
          master.connect(context.destination)
        }
        if (context.state === 'suspended') context.resume()
      } catch { /* audio unsupported */ }
      store.set('sound', true)
      updateSoundButton()
    }
    function tone({ freq, start, duration, type = 'sine', gain = 0.3, slideTo = null, filter = null }) {
      const osc = context.createOscillator()
      const amp = context.createGain()
      osc.type = type
      osc.frequency.setValueAtTime(freq, start)
      if (slideTo) osc.frequency.exponentialRampToValueAtTime(slideTo, start + duration)
      amp.gain.setValueAtTime(0.0001, start)
      amp.gain.exponentialRampToValueAtTime(gain, start + 0.01)
      amp.gain.exponentialRampToValueAtTime(0.0001, start + duration)
      let node = osc
      if (filter) {
        const lowpass = context.createBiquadFilter()
        lowpass.type = 'lowpass'
        lowpass.frequency.value = filter
        osc.connect(lowpass)
        node = lowpass
      }
      node.connect(amp)
      amp.connect(master)
      osc.start(start)
      osc.stop(start + duration + 0.05)
    }
    function noise(start, duration, gain) {
      const buffer = context.createBuffer(1, Math.floor(context.sampleRate * duration), context.sampleRate)
      const data = buffer.getChannelData(0)
      for (let i = 0; i < data.length; i += 1) data[i] = Math.random() * 2 - 1
      const source = context.createBufferSource()
      source.buffer = buffer
      const highpass = context.createBiquadFilter()
      highpass.type = 'highpass'
      highpass.frequency.value = 7000
      const amp = context.createGain()
      amp.gain.setValueAtTime(gain, start)
      amp.gain.exponentialRampToValueAtTime(0.0001, start + duration)
      source.connect(highpass)
      highpass.connect(amp)
      amp.connect(master)
      source.start(start)
    }
    // A minor tension ostinato; tempo rises as the clock runs down.
    const BASS = [55, 55, 65.41, 55, 49, 55, 73.42, 65.41]
    const LEAD = [440, 523.25, 659.25, 523.25]
    function scheduleBeat(time, remainingMs) {
      const step = beatIndex % 8
      tone({ freq: 140, slideTo: 42, start: time, duration: 0.22, gain: 0.55 })
      noise(time + 0.5 * beatLength(remainingMs), 0.05, 0.12)
      tone({ freq: BASS[step], start: time, duration: beatLength(remainingMs) * 0.9, type: 'sawtooth', gain: 0.16, filter: 420 })
      if (remainingMs < 30000) tone({ freq: LEAD[beatIndex % 4], start: time, duration: 0.14, type: 'square', gain: 0.05, filter: 2400 })
      beatIndex += 1
    }
    function beatLength(remainingMs) {
      const bpm = remainingMs > 30000 ? 112 : remainingMs > 10000 ? 132 : 156
      return 60 / bpm
    }
    function startMusic(getRemaining) {
      if (!unlocked() || !enabled() || scheduler) return
      nextBeat = context.currentTime + 0.05
      beatIndex = 0
      scheduler = setInterval(() => {
        const remaining = getRemaining()
        if (remaining <= 0) return stopMusic()
        while (nextBeat < context.currentTime + 0.2) {
          scheduleBeat(nextBeat, remaining)
          nextBeat += beatLength(remaining)
        }
      }, 50)
    }
    function stopMusic() {
      clearInterval(scheduler)
      scheduler = 0
    }
    return {
      unlock,
      unlocked,
      startMusic,
      stopMusic,
      isPlaying: () => Boolean(scheduler),
      blip(freq = 880, duration = 0.12) {
        if (!unlocked() || !enabled()) return
        tone({ freq, start: context.currentTime, duration, type: 'triangle', gain: 0.35 })
      },
      horn() {
        if (!unlocked() || !enabled()) return
        const start = context.currentTime
        for (const freq of [110, 164.81, 220, 277.18]) tone({ freq, start, duration: 1.8, type: 'sawtooth', gain: 0.12, filter: 1600 })
      },
      fanfare() {
        if (!unlocked() || !enabled()) return
        const start = context.currentTime
        ;[523.25, 659.25, 783.99, 1046.5].forEach((freq, index) => tone({ freq, start: start + index * 0.16, duration: index === 3 ? 1.2 : 0.22, type: 'triangle', gain: 0.3 }))
      },
    }
  })()

  function updateSoundButton() {
    const button = $('#sound-btn')
    const wanted = board && board.timerSound !== false && board.timer
    button.hidden = !wanted || audio.unlocked()
  }

  // ---------- round timer ----------
  let lastWholeSecond = null
  let timesUpUntil = 0
  let timesUpFor = null
  function timerRemaining() {
    const timer = board?.timer
    if (!timer) return 0
    return timer.running && timer.endsAt ? Math.max(0, timer.endsAt - serverNow()) : timer.remaining
  }
  function formatClock(ms) {
    const total = Math.ceil(ms / 1000)
    return `${pad(Math.floor(total / 60))}:${pad(total % 60)}`
  }
  function tickTimer() {
    const timer = board?.timer
    const wrap = $('#timer')
    const final = $('#final-minute')
    updateSoundButton()
    if (!timer) {
      wrap.hidden = true
      final.hidden = true
      audio.stopMusic()
      lastWholeSecond = null
      return
    }
    const remaining = timerRemaining()
    wrap.hidden = false
    wrap.dataset.state = remaining <= 0 ? 'done' : !timer.running ? 'paused' : remaining <= 10000 ? 'critical' : remaining <= 60000 ? 'final' : 'running'
    $('#timer-label').textContent = `R${timer.round} TIMER${!timer.running && remaining > 0 ? ' · PAUSED' : ''}`
    $('#timer-value').textContent = formatClock(remaining)
    $('#timer-bar').style.width = `${timer.duration ? Math.max(0, Math.min(100, (remaining / timer.duration) * 100)) : 0}%`

    const key = `${timer.round}:${timer.endsAt}`
    const inFinal = timer.running && remaining > 0 && remaining <= 60000
    if (timer.running && remaining <= 0 && timesUpFor !== key && lastWholeSecond > 0) {
      timesUpFor = key
      timesUpUntil = Date.now() + 5000
      audio.stopMusic()
      audio.horn()
      announce(`Time is up for round ${timer.round}`)
    }
    const showTimesUp = Date.now() < timesUpUntil
    final.hidden = !inFinal && !showTimesUp
    final.dataset.size = showTimesUp || remaining <= 10000 ? 'full' : 'dock'
    final.classList.toggle('is-done', showTimesUp)
    $('#final-kicker').textContent = showTimesUp ? 'ROUND COMPLETE' : 'FINAL MINUTE'
    $('#final-value').textContent = showTimesUp ? "TIME'S UP" : String(Math.ceil(remaining / 1000))
    $('#final-round').textContent = `R${timer.round} · ${timer.name.toUpperCase()}`

    if (inFinal) {
      if (!audio.isPlaying()) audio.startMusic(timerRemaining)
      const whole = Math.ceil(remaining / 1000)
      if (whole !== lastWholeSecond) {
        if (whole <= 10) {
          audio.blip(whole <= 3 ? 1320 : 990, 0.1)
          const node = $('#final-value')
          node.classList.remove('is-tick')
          void node.offsetWidth
          node.classList.add('is-tick')
        }
        if (whole === 60) announce('One minute remaining')
      }
      lastWholeSecond = whole
    } else {
      audio.stopMusic()
      lastWholeSecond = timer.running ? Math.ceil(remaining / 1000) : null
    }
  }

  // ---------- controls ----------
  function setMode(next) {
    if (next === mode) return
    mode = next
    store.set('mode', mode)
    lastSignature = ''
    render()
  }
  function setScope(next) {
    if (next === scope) return
    scope = next
    store.set('scope', scope)
    lastSignature = ''
    render()
  }
  $$('.mode-btn').forEach((button) => button.addEventListener('click', () => setMode(button.dataset.mode)))
  $$('.scope-btn').forEach((button) => button.addEventListener('click', () => setScope(button.dataset.scope)))
  $('#sound-btn').addEventListener('click', () => audio.unlock())
  $('#champion').addEventListener('click', closeChampion)
  document.addEventListener('pointerdown', () => { if (store.get('sound', false)) audio.unlock() }, { once: true })
  document.addEventListener('keydown', (event) => {
    if (event.target.closest?.('input,select,textarea')) return
    const key = event.key.toLowerCase()
    if (key === 'escape') closeChampion()
    if (key === 'l') setMode('live')
    if (key === 's') setMode('ranked')
    if (key === 'm') audio.unlock()
    if (mode === 'ranked' && ['0', '1', '2', '3'].includes(key)) {
      const next = key === '0' ? 'overall' : key
      if (next === 'overall' || board?.settings.revealedRounds.includes(Number(next))) setScope(next)
    }
  })

  let resizeFrame = 0
  window.addEventListener('resize', () => {
    cancelAnimationFrame(resizeFrame)
    resizeFrame = requestAnimationFrame(() => {
      if (!board) return
      if (mode === 'live') layoutLive(board.teams.length)
      else layoutList($$('#ranked-list .row').length)
    })
  })
  reducedMotion.addEventListener?.('change', () => { lastSignature = ''; render() })

  document.addEventListener('visibilitychange', () => { if (!document.hidden) poll() })
  setInterval(() => { if (!document.hidden) poll() }, POLL_MS)
  setInterval(() => { updateLive(); tickTimer() }, 250)
  poll()
})()
