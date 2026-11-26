const fs = require('node:fs');
const file = process.env.DB_FILE || 'data.db';
for (const suffix of ['', '-shm', '-wal']) if (fs.existsSync(file + suffix)) fs.unlinkSync(file + suffix);
console.log(`Removed ${file} database files.`);
