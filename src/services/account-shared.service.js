import { recordAuditLog } from '../modules/audit/audit.repository.js'
import { hashPassword, verifyPassword } from '../modules/auth/password.js'
import {
  getUserPasswordHashById,
  listBuyerNotificationsPaginated,
  markBuyerNotificationAsRead,
  updatePasswordAndRevokeUserSessions,
} from '../modules/buyer/buyer.repository.js'

function createHttpError(status, code, publicMessage) {
  const err = new Error(publicMessage)
  err.status = status
  err.code = code
  err.publicMessage = publicMessage
  return err
}

export function listUserNotifications(pool, userId, pagination) {
  return listBuyerNotificationsPaginated(pool, userId, pagination)
}

export async function markUserNotificationRead(pool, userId, notificationId) {
  const notification = await markBuyerNotificationAsRead(pool, notificationId, userId)
  if (!notification) throw createHttpError(404, 'notification_not_found', 'Notification not found.')
  return { notification }
}

export async function changeUserPassword(pool, userId, { currentPassword, newPassword, auditAction }) {
  const userRow = await getUserPasswordHashById(pool, userId)
  if (!userRow) throw createHttpError(404, 'not_found', 'Account not found.')

  const valid = await verifyPassword(currentPassword, userRow.passwordHash)
  if (!valid) {
    throw createHttpError(401, 'invalid_current_password', 'Current password is incorrect.')
  }

  if (currentPassword === newPassword) {
    throw createHttpError(422, 'password_unchanged', 'New password must differ from your current password.')
  }

  const newHash = await hashPassword(newPassword)
  const conn = await pool.getConnection()
  try {
    await conn.beginTransaction()
    await updatePasswordAndRevokeUserSessions(conn, userId, newHash)
    await recordAuditLog(conn, {
      actorId: userId,
      action: auditAction,
      entityType: 'user',
      entityId: userId,
      metadata: { sessionsRevoked: true },
    })
    await conn.commit()
  } catch (err) {
    await conn.rollback().catch(() => {})
    throw err
  } finally {
    conn.release()
  }

  return { passwordChanged: true }
}
