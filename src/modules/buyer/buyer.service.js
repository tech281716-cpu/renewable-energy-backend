import { cancelUnpaidBuyerOrder } from '../checkout/inventory-reservations.service.js'
import { recordAuditLog } from '../audit/audit.repository.js'
import { hashPassword, verifyPassword } from '../auth/password.js'
import {
  findBuyerOrderDetail,
  getBuyerDashboardData,
  getBuyerProfileById,
  getUserPasswordHashById,
  insertBuyerAddress,
  listBuyerAddresses,
  listBuyerNotificationsPaginated,
  listBuyerOrdersPaginated,
  markBuyerNotificationAsRead,
  patchBuyerAddress,
  removeBuyerAddress,
  updateBuyerProfileById,
  updatePasswordAndRevokeUserSessions,
} from './buyer.repository.js'

function createHttpError(status, code, publicMessage) {
  const err = new Error(publicMessage)
  err.status = status
  err.code = code
  err.publicMessage = publicMessage
  return err
}

export function createBuyerService(pool) {
  return {
    async getDashboard(buyerId) {
      const profile = await getBuyerProfileById(pool, buyerId)
      const dashboard = await getBuyerDashboardData(pool, buyerId)
      return { profile, ...dashboard }
    },

    async getProfile(buyerId) {
      const profile = await getBuyerProfileById(pool, buyerId)
      if (!profile) throw createHttpError(404, 'not_found', 'Customer profile not found.')
      return { profile }
    },

    async updateProfile(buyerId, input) {
      const profile = await updateBuyerProfileById(pool, buyerId, input)
      if (!profile) throw createHttpError(404, 'not_found', 'Customer profile not found.')
      await recordAuditLog(pool, {
        actorId: buyerId,
        action: 'buyer.profile_updated',
        entityType: 'user',
        entityId: buyerId,
      })
      return { profile }
    },

    async listAddresses(buyerId) {
      const items = await listBuyerAddresses(pool, buyerId)
      return { items }
    },

    async createAddress(buyerId, input) {
      const conn = await pool.getConnection()
      try {
        await conn.beginTransaction()
        const address = await insertBuyerAddress(conn, buyerId, input)
        await recordAuditLog(conn, {
          actorId: buyerId,
          action: 'buyer.address_created',
          entityType: 'address',
          entityId: address.id,
        })
        await conn.commit()
        return { address }
      } catch (err) {
        await conn.rollback().catch(() => {})
        throw err
      } finally {
        conn.release()
      }
    },

    async updateAddress(buyerId, addressId, patch) {
      const conn = await pool.getConnection()
      try {
        await conn.beginTransaction()
        const address = await patchBuyerAddress(conn, addressId, buyerId, patch)
        if (!address) {
          await conn.rollback()
          throw createHttpError(404, 'address_not_found', 'Address not found.')
        }
        await recordAuditLog(conn, {
          actorId: buyerId,
          action: 'buyer.address_updated',
          entityType: 'address',
          entityId: addressId,
        })
        await conn.commit()
        return { address }
      } catch (err) {
        await conn.rollback().catch(() => {})
        throw err
      } finally {
        conn.release()
      }
    },

    async deleteAddress(buyerId, addressId) {
      const deleted = await removeBuyerAddress(pool, addressId, buyerId)
      if (!deleted) {
        throw createHttpError(404, 'address_not_found', 'Address not found.')
      }
      await recordAuditLog(pool, {
        actorId: buyerId,
        action: 'buyer.address_deleted',
        entityType: 'address',
        entityId: addressId,
      })
      return { deleted: true }
    },

    listOrders(buyerId, pagination) {
      return listBuyerOrdersPaginated(pool, buyerId, pagination)
    },

    async getOrderDetail(buyerId, orderId) {
      const order = await findBuyerOrderDetail(pool, orderId, buyerId)
      if (!order) throw createHttpError(404, 'order_not_found', 'Order not found.')
      return { order }
    },

    async cancelUnpaidOrder(buyerId, orderId, requestMeta) {
      await cancelUnpaidBuyerOrder(pool, buyerId, orderId, requestMeta)
      const order = await findBuyerOrderDetail(pool, orderId, buyerId)
      return { order }
    },

    listNotifications(buyerId, pagination) {
      return listBuyerNotificationsPaginated(pool, buyerId, pagination)
    },

    async markNotificationRead(buyerId, notificationId) {
      const notification = await markBuyerNotificationAsRead(pool, notificationId, buyerId)
      if (!notification) throw createHttpError(404, 'notification_not_found', 'Notification not found.')
      return { notification }
    },

    async changePassword(buyerId, { currentPassword, newPassword }) {
      const userRow = await getUserPasswordHashById(pool, buyerId)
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
        await updatePasswordAndRevokeUserSessions(conn, buyerId, newHash)
        await recordAuditLog(conn, {
          actorId: buyerId,
          action: 'buyer.password_changed',
          entityType: 'user',
          entityId: buyerId,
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
    },
  }
}
