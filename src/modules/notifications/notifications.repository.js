export async function createNotification(executor, { userId, type, title, body, entityType = null, entityId = null }) {
  const [result] = await executor.query(
    `INSERT INTO notifications (user_id, type, title, body, entity_type, entity_id)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [userId, type, title, body, entityType, entityId],
  )
  return result.insertId
}
