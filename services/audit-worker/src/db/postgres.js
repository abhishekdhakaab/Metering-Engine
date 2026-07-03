const { Pool } = require('pg');

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  max: 3,
});

pool.on('error', (err) => {
  console.error('postgres pool error:', err.message);
});

module.exports = pool;
