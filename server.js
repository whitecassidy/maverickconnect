const express = require('express');
const path = require('node:path');
const db = require('./db');
const { calculateScore, validateScore } = require('./scoring');
const { parseCsv } = require('./csv');

const app = express();
const PORT = Number(process.env.PORT || 3000);
const CREW_PIN = process.env.CREW_PIN || '1234';
const ADMIN_PIN = process.env.ADMIN_PIN || '9999';
const ADMIN_EMAIL = (process.env.ADMIN_EMAIL || 'e.karthickraja2004@gmail.com').toLowerCase();
const attempts = new Map();
const clients = new Set();
app.use((req, res, next) => { res.set({ 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'strict-origin-when-cross-origin', 'Strict-Transport-Security': 'max-age=63072000', 'Permissions-Policy': 'camera=(), microphone=(), geolocation=()', 'X-Frame-Options': 'SAMEORIGIN' }); next(); });
app.use(express.json({ limit: '1mb' }));
app.use(express.static(path.join(__dirname, 'public')));
const sendError = (res, status, error) => res.status(status).json({ error });
function auth(req, res, admin = false) {
  const pin = req.get('x-pin');
  if (!pin || (admin ? pin !== ADMIN_PIN : pin !== CREW_PIN && pin !== ADMIN_PIN)) {
    sendError(res, 401, admin ? 'Admin access required.' : 'Coordinator PIN required.');
    return false;
  }
  return true;
}
function broadcast() { for (const client of clients) client.write('event: change\ndata: {}\n\n'); }
app.get('/api/state', (_req, res) => {
  const teams = Number(db.prepare("SELECT value FROM config WHERE key='teams'").get()?.value || 30);
  const ranked = db.prepare("SELECT value FROM config WHERE key='ranked'").get()?.value === 'true';
  const names = Object.fromEntries(db.prepare('SELECT id,name FROM teams').all().map(x => [x.id, x.name]));
  const scores = db.prepare('SELECT team,game,score,detail,by,at FROM scores WHERE team <= ?').all(teams).map(row => ({ ...row, detail: JSON.parse(row.detail || '{}') }));
  const latest = db.prepare('SELECT team,game,score,by,at FROM scores ORDER BY at DESC LIMIT 1').get() || null;
  res.json({ teams, ranked, names, scores, latest, now: Date.now(), coordinators: db.prepare('SELECT name FROM coordinators ORDER BY name').all().map(x => x.name) });
});
app.get('/api/stream', (req, res) => {
  res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
  res.flushHeaders(); clients.add(res); res.write('event: change\ndata: {}\n\n');
  const heartbeat = setInterval(() => res.write(': heartbeat\n\n'), 25000);
  req.on('close', () => { clearInterval(heartbeat); clients.delete(res); });
});
app.post('/api/login', (req, res) => {
  const ip = req.ip; const state = attempts.get(ip) || { count: 0, until: 0 };
  if (Date.now() < state.until) return sendError(res, 429, 'Too many attempts. Try again in one minute.');
  const pin = String(req.body?.pin || '');
  if (pin === ADMIN_PIN) { if (String(req.body?.email || '').toLowerCase() !== ADMIN_EMAIL) return sendError(res, 401, 'Use the administrator email assigned to this event.'); attempts.delete(ip); return res.json({ role: 'admin' }); }
  if (pin === CREW_PIN) { attempts.delete(ip); return res.json({ role: 'crew' }); }
  state.count += 1; if (state.count >= 5) { state.count = 0; state.until = Date.now() + 60000; }
  attempts.set(ip, state); return sendError(res, 401, 'That PIN did not match.');
});
app.put('/api/scores/:team/:game', (req, res) => {
  if (!auth(req, res)) return;
  const team = Number(req.params.team), game = Number(req.params.game), { score, detail = {}, by } = req.body || {};
  const count = Number(db.prepare("SELECT value FROM config WHERE key='teams'").get().value);
  if (!Number.isInteger(team) || team < 1 || team > count || ![1,2,3].includes(game)) return sendError(res, 400, 'Invalid team or game.');
  if (score === null || score === '') { db.prepare('DELETE FROM scores WHERE team=? AND game=?').run(team, game); broadcast(); return res.json({ ok: true }); }
  const value = Number(score);
  if (!validateScore(game, value, detail)) return sendError(res, 400, 'Score or game details are outside the allowed range.');
  db.prepare('INSERT INTO scores(team,game,score,detail,by,at) VALUES(?,?,?,?,?,?) ON CONFLICT(team,game) DO UPDATE SET score=excluded.score,detail=excluded.detail,by=excluded.by,at=excluded.at').run(team, game, value, JSON.stringify(detail), String(by || 'Coordinator').slice(0,80), Date.now());
  broadcast(); res.json({ ok: true, score: value });
});
app.delete('/api/scores/:team/:game', (req, res) => { if (!auth(req,res)) return; db.prepare('DELETE FROM scores WHERE team=? AND game=?').run(Number(req.params.team), Number(req.params.game)); broadcast(); res.json({ok:true}); });
app.post('/api/scores/bulk', (req,res) => {
  if (!auth(req,res)) return;
  const {game, rows, by} = req.body || {}; if (game !== 3 || !Array.isArray(rows)) return sendError(res,400,'Invalid CSV score upload.');
  const upsert = db.prepare('INSERT INTO scores(team,game,score,detail,by,at) VALUES(?,3,?,?,?,?) ON CONFLICT(team,game) DO UPDATE SET score=excluded.score,detail=excluded.detail,by=excluded.by,at=excluded.at');
  const txn = db.transaction(items => items.forEach(row => upsert.run(row.team,row.score,'{}',`${String(by||'Coordinator').slice(0,80)} (CSV)`,Date.now())));
  const count=Number(db.prepare("SELECT value FROM config WHERE key='teams'").get().value); for(const row of rows) if(!Number.isInteger(row.team)||row.team<1||row.team>count||!validateScore(3,Number(row.score),{})) return sendError(res,400,'One or more rows are invalid.');
  txn(rows); broadcast(); res.json({ok:true, updated:rows.length});
});
app.post('/api/csv/preview', (req,res) => { if(!auth(req,res))return; const state=app.locals.state(); const rows=parseCsv(String(req.body?.csv||''),state); res.json(rows); });
app.put('/api/teams/:id', (req,res)=>{ if(!auth(req,res,true))return; const id=Number(req.params.id), name=String(req.body?.name||'').trim().slice(0,50); if(!Number.isInteger(id)||id<1||id>100||!name)return sendError(res,400,'Enter a team name.'); db.prepare('INSERT INTO teams(id,name) VALUES(?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name').run(id,name); broadcast(); res.json({ok:true}); });
app.put('/api/config',(req,res)=>{if(!auth(req,res,true))return; const {teams,ranked}=req.body||{}; if(teams!==undefined){if(!Number.isInteger(teams)||teams<1||teams>100)return sendError(res,400,'Team count must be 1–100.');db.prepare("UPDATE config SET value=? WHERE key='teams'").run(String(teams));} if(ranked!==undefined)db.prepare("UPDATE config SET value=? WHERE key='ranked'").run(ranked?'true':'false'); broadcast(); res.json({ok:true});});
app.post('/api/coordinators',(req,res)=>{if(!auth(req,res,true))return;const name=String(req.body?.name||'').trim().slice(0,60);if(!name)return sendError(res,400,'Enter a coordinator name.');try{db.prepare('INSERT INTO coordinators(name) VALUES(?)').run(name);broadcast();res.json({ok:true});}catch{return sendError(res,409,'That coordinator is already on the crew.');}});
app.delete('/api/coordinators/:name',(req,res)=>{if(!auth(req,res,true))return;db.prepare('DELETE FROM coordinators WHERE name=?').run(decodeURIComponent(req.params.name));broadcast();res.json({ok:true});});
app.locals.state = () => ({teams:Number(db.prepare("SELECT value FROM config WHERE key='teams'").get().value), names:Object.fromEntries(db.prepare('SELECT id,name FROM teams').all().map(x=>[x.id,x.name]))});
app.get('/crew',(_req,res)=>res.sendFile(path.join(__dirname,'public','crew.html')));
app.get('/',(_req,res)=>res.sendFile(path.join(__dirname,'public','index.html')));
app.listen(PORT,'0.0.0.0',()=>console.log(`Crewboard listening on ${PORT}`));
