// Invoked with the candidate's installed drivers and the build-only environment.
const host = new URL(process.env.DATABASE_URL).hostname
const local = ['127.0.0.1', 'localhost', '[::1]'].includes(host)
const { Pool } = local ? require('pg') : require('@neondatabase/serverless')
const pool = new Pool({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 8000 })

async function check() {
  try {
    const { rows } = await pool.query('SHOW transaction_read_only')
    if (rows[0]?.transaction_read_only !== 'on') throw new Error('Read-only session required')
  } finally {
    await pool.end()
  }
}

check().catch(() => {
  console.error('Cannot verify a read-only build database session')
  process.exitCode = 1
})
