/**
 * Acquires a non-blocking MySQL named lock (`GET_LOCK(name, 0)`) on a dedicated
 * connection for single-run job execution across concurrent workers/requests.
 */
export async function withSingleRunLease(pool, leaseName, work) {
  const conn = await pool.getConnection()
  let acquired = false
  try {
    const [[row]] = await conn.query(`SELECT GET_LOCK(?, 0) AS acquired`, [leaseName])
    acquired = Number(row?.acquired) === 1
    if (!acquired) {
      return { skippedDueToLease: true, leaseName }
    }
    const result = await work()
    return { skippedDueToLease: false, ...result }
  } finally {
    if (acquired) {
      await conn.query(`SELECT RELEASE_LOCK(?)`, [leaseName]).catch(() => {})
    }
    conn.release()
  }
}
