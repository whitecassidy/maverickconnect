const Database = require('better-sqlite3');
const { DEFAULT_SCORE_FORMATS } = require('./scoring');
const db = new Database(process.env.DB_FILE || 'data.db');
db.pragma('journal_mode = WAL');
db.exec(`CREATE TABLE IF NOT EXISTS config(key TEXT PRIMARY KEY,value TEXT NOT NULL); CREATE TABLE IF NOT EXISTS teams(id INTEGER PRIMARY KEY,name TEXT NOT NULL); CREATE TABLE IF NOT EXISTS scores(team INTEGER NOT NULL,game INTEGER NOT NULL,score REAL NOT NULL,detail TEXT,by TEXT,at INTEGER,PRIMARY KEY(team,game)); CREATE TABLE IF NOT EXISTS coordinators(name TEXT PRIMARY KEY);`);
const coordinatorColumns = new Set(db.prepare('PRAGMA table_info(coordinators)').all().map((column) => column.name))
if (!coordinatorColumns.has('pin_hash')) db.exec("ALTER TABLE coordinators ADD COLUMN pin_hash TEXT NOT NULL DEFAULT ''")
db.exec('CREATE TABLE IF NOT EXISTS coordinator_teams(coordinator TEXT NOT NULL,team_id INTEGER NOT NULL,PRIMARY KEY(coordinator,team_id),FOREIGN KEY(coordinator) REFERENCES coordinators(name) ON DELETE CASCADE)')
const set = db.prepare('INSERT OR IGNORE INTO config(key,value) VALUES(?,?)');
set.run('teams','30'); set.run('ranked','false'); set.run('scoreFormats', JSON.stringify(DEFAULT_SCORE_FORMATS));
module.exports = db;
