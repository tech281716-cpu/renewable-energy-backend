import { recordAuditLog } from '../audit/audit.repository.js'
import { createNotification } from '../notifications/notifications.repository.js'
import { getSellerApprovedCategories } from '../products/product-eligibility.js'

function createError(status, code, publicMessage, details) {
  const err = new Error(publicMessage)
  err.status = status
  err.code = code
  err.publicMessage = publicMessage
  if (details) err.details = details
  return err
}

async function withTransaction(pool, work) {
  const conn = await pool.getConnection()
  try {
    await conn.beginTransaction()
    const result = await work(conn)
    await conn.commit()
    return result
  } catch (err) {
    await conn.rollback().catch(() => {})
    throw err
  } finally {
    conn.release()
  }
}

export async function listSellerCategoryRequests(executor, sellerId) {
  const [rows] = await executor.query(
    `SELECT scr.id, scr.seller_id AS sellerId, scr.category_id AS categoryId,
            scr.request_type AS requestType, scr.status, scr.request_reason AS requestReason,
            scr.review_note AS reviewNote, scr.reviewed_by AS reviewedBy,
            scr.submitted_at AS submittedAt, scr.reviewed_at AS reviewedAt,
            scr.kyc_submission_version AS kycSubmissionVersion,
            c.name AS categoryName, c.slug AS categorySlug, c.active AS categoryActive
     FROM seller_category_requests scr
     INNER JOIN categories c ON c.id = scr.category_id
     WHERE scr.seller_id = ?
     ORDER BY scr.submitted_at DESC, scr.id DESC`,
    [sellerId],
  )
  return rows.map((r) => ({ ...r, categoryActive: Boolean(r.categoryActive) }))
}

export async function listAllSellerCategoryPermissions(executor, sellerId) {
  const [rows] = await executor.query(
    `SELECT sc.id, sc.seller_id AS sellerId, sc.category_id AS categoryId, sc.status,
            sc.approved_by AS approvedBy, sc.approved_at AS approvedAt,
            sc.revoked_by AS revokedBy, sc.revoked_at AS revokedAt, sc.revocation_reason AS revocationReason,
            c.name AS categoryName, c.slug AS categorySlug, c.active AS categoryActive
     FROM seller_categories sc
     INNER JOIN categories c ON c.id = sc.category_id
     WHERE sc.seller_id = ?
     ORDER BY c.sort_order ASC, c.name ASC`,
    [sellerId],
  )
  return rows.map((r) => ({ ...r, categoryActive: Boolean(r.categoryActive) }))
}

export function createSellerCategoriesService(pool) {
  return {
    async getSellerCategoriesOverview(auth) {
      const sellerId = auth?.sellerProfile?.id
      if (!sellerId) throw createError(403, 'forbidden', 'Seller profile is required.')

      const [approvedCategories, allPermissions, requests, activeCategoriesResult] = await Promise.all([
        getSellerApprovedCategories(pool, sellerId),
        listAllSellerCategoryPermissions(pool, sellerId),
        listSellerCategoryRequests(pool, sellerId),
        pool.query(
          `SELECT id, name, slug, description, sort_order AS sortOrder
           FROM categories WHERE active = TRUE ORDER BY sort_order ASC, name ASC`,
        ),
      ])

      const activeCategories = activeCategoriesResult[0]
      const approvedIds = new Set(allPermissions.filter((p) => p.status === 'approved').map((p) => Number(p.categoryId)))
      const pendingIds = new Set(requests.filter((r) => r.status === 'pending').map((r) => Number(r.categoryId)))

      const requestableCategories = activeCategories.filter(
        (c) => !approvedIds.has(Number(c.id)) && !pendingIds.has(Number(c.id)),
      )

      return {
        approvedCategories,
        revokedCategories: allPermissions.filter((p) => p.status === 'revoked'),
        requests,
        requestableCategories,
      }
    },

    async listRequestsForSeller(auth) {
      const sellerId = auth?.sellerProfile?.id
      if (!sellerId) throw createError(403, 'forbidden', 'Seller profile is required.')
      return { items: await listSellerCategoryRequests(pool, sellerId) }
    },

    async createAdditionalRequest(auth, { categoryId, reason }) {
      const userId = auth?.user?.id
      const sellerId = auth?.sellerProfile?.id
      if (!userId || !sellerId) throw createError(403, 'forbidden', 'Seller profile is required.')

      const requestId = await withTransaction(pool, async (conn) => {
        const [[seller]] = await conn.query(
          `SELECT sp.id, sp.store_name AS storeName, sp.kyc_status AS kycStatus, u.status AS userStatus
           FROM seller_profiles sp INNER JOIN users u ON u.id = sp.user_id
           WHERE sp.id = ? LIMIT 1 FOR UPDATE`,
          [sellerId],
        )
        if (!seller || seller.userStatus !== 'active') {
          throw createError(403, 'account_suspended', 'Seller account is not active.')
        }
        if (seller.kycStatus !== 'approved') {
          throw createError(403, 'seller_not_approved', 'Seller KYC must be approved before requesting additional categories.')
        }

        const [[category]] = await conn.query(
          `SELECT id, name, active FROM categories WHERE id = ? LIMIT 1`,
          [categoryId],
        )
        if (!category || !category.active) {
          throw createError(422, 'invalid_category', 'Select an active product category.')
        }

        const [[existingPerm]] = await conn.query(
          `SELECT id, status FROM seller_categories WHERE seller_id = ? AND category_id = ? LIMIT 1 FOR UPDATE`,
          [sellerId, categoryId],
        )
        if (existingPerm?.status === 'approved') {
          throw createError(409, 'already_approved', 'You already have active permission for this category.')
        }

        const [[existingPending]] = await conn.query(
          `SELECT id FROM seller_category_requests WHERE seller_id = ? AND category_id = ? AND status = 'pending' LIMIT 1 FOR UPDATE`,
          [sellerId, categoryId],
        )
        if (existingPending) {
          throw createError(409, 'duplicate_pending_request', 'A pending request already exists for this category.')
        }

        try {
          const [res] = await conn.execute(
            `INSERT INTO seller_category_requests (seller_id, category_id, request_type, status, request_reason, submitted_at)
             VALUES (?, ?, 'additional', 'pending', ?, NOW(3))`,
            [sellerId, categoryId, reason],
          )
          await createNotification(conn, {
            userId,
            type: 'category_request_submitted',
            title: 'Category request submitted',
            body: `Your request to sell in "${category.name}" has been submitted for administrator review.`,
            entityType: 'seller_category_request',
            entityId: res.insertId,
          })
          await recordAuditLog(conn, {
            actorId: userId,
            action: 'seller.category_request_submitted',
            entityType: 'seller_category_request',
            entityId: res.insertId,
            metadata: { sellerId, categoryId, requestType: 'additional' },
          })
          return res.insertId
        } catch (err) {
          if (err?.code === 'ER_DUP_ENTRY') {
            throw createError(409, 'duplicate_pending_request', 'A pending request already exists for this category.')
          }
          throw err
        }
      })

      const requests = await listSellerCategoryRequests(pool, sellerId)
      return requests.find((r) => Number(r.id) === Number(requestId)) || requests[0]
    },

    async listAdminCategoryRequests({ status = 'all', requestType = 'all', q = '' } = {}) {
      const conditions = []
      const params = []
      if (status !== 'all') {
        conditions.push('scr.status = ?')
        params.push(status)
      }
      if (requestType !== 'all') {
        conditions.push('scr.request_type = ?')
        params.push(requestType)
      }
      if (q && q.trim()) {
        conditions.push('(sp.store_name LIKE ? OR c.name LIKE ? OR u.email LIKE ?)')
        const like = `%${q.trim()}%`
        params.push(like, like, like)
      }
      const whereSql = conditions.length ? `WHERE ${conditions.join(' AND ')}` : ''
      const [rows] = await pool.query(
        `SELECT scr.id, scr.seller_id AS sellerId, scr.category_id AS categoryId,
                scr.request_type AS requestType, scr.status, scr.request_reason AS requestReason,
                scr.review_note AS reviewNote, scr.reviewed_by AS reviewedBy,
                scr.submitted_at AS submittedAt, scr.reviewed_at AS reviewedAt,
                scr.kyc_submission_version AS kycSubmissionVersion,
                c.name AS categoryName, c.slug AS categorySlug, c.active AS categoryActive,
                sp.store_name AS storeName, sp.kyc_status AS sellerKycStatus,
                u.email AS sellerEmail, u.status AS sellerUserStatus
         FROM seller_category_requests scr
         INNER JOIN categories c ON c.id = scr.category_id
         INNER JOIN seller_profiles sp ON sp.id = scr.seller_id
         INNER JOIN users u ON u.id = sp.user_id
         ${whereSql}
         ORDER BY FIELD(scr.status, 'pending', 'approved', 'rejected', 'superseded'), scr.submitted_at DESC, scr.id DESC`,
        params,
      )
      return {
        items: rows.map((r) => ({ ...r, categoryActive: Boolean(r.categoryActive) })),
      }
    },

    async getAdminCategoryRequestDetail(requestId) {
      const [rows] = await pool.query(
        `SELECT scr.id, scr.seller_id AS sellerId, scr.category_id AS categoryId,
                scr.request_type AS requestType, scr.status, scr.request_reason AS requestReason,
                scr.review_note AS reviewNote, scr.reviewed_by AS reviewedBy,
                scr.submitted_at AS submittedAt, scr.reviewed_at AS reviewedAt,
                scr.kyc_submission_version AS kycSubmissionVersion,
                c.name AS categoryName, c.slug AS categorySlug, c.active AS categoryActive,
                sp.store_name AS storeName, sp.kyc_status AS sellerKycStatus,
                u.id AS sellerUserId, u.email AS sellerEmail, u.status AS sellerUserStatus
         FROM seller_category_requests scr
         INNER JOIN categories c ON c.id = scr.category_id
         INNER JOIN seller_profiles sp ON sp.id = scr.seller_id
         INNER JOIN users u ON u.id = sp.user_id
         WHERE scr.id = ?
         LIMIT 1`,
        [requestId],
      )
      const row = rows[0] || null
      if (!row) throw createError(404, 'category_request_not_found', 'Category request not found.')
      const permissions = await listAllSellerCategoryPermissions(pool, row.sellerId)
      return { ...row, categoryActive: Boolean(row.categoryActive), sellerPermissions: permissions }
    },

    async approveAdditionalRequest(adminUserId, requestId, { note = null } = {}) {
      await withTransaction(pool, async (conn) => {
        const [[reqRow]] = await conn.query(
          `SELECT scr.id, scr.seller_id AS sellerId, scr.category_id AS categoryId, scr.status,
                  scr.request_type AS requestType,
                  sp.user_id AS sellerUserId, sp.kyc_status AS sellerKycStatus, sp.store_name AS storeName,
                  u.status AS sellerUserStatus,
                  c.name AS categoryName, c.active AS categoryActive
           FROM seller_category_requests scr
           INNER JOIN seller_profiles sp ON sp.id = scr.seller_id
           INNER JOIN users u ON u.id = sp.user_id
           INNER JOIN categories c ON c.id = scr.category_id
           WHERE scr.id = ?
           LIMIT 1 FOR UPDATE`,
          [requestId],
        )
        if (!reqRow) throw createError(404, 'category_request_not_found', 'Category request not found.')
        if (reqRow.status !== 'pending') {
          throw createError(409, 'invalid_state', 'Only pending category requests can be approved.')
        }
        if (reqRow.sellerUserStatus !== 'active' || reqRow.sellerKycStatus !== 'approved') {
          throw createError(409, 'seller_not_eligible', 'Seller must be active and KYC-approved.')
        }
        if (!reqRow.categoryActive) {
          throw createError(422, 'invalid_category', 'Cannot approve an inactive category.')
        }

        await conn.execute(
          `UPDATE seller_category_requests
           SET status = 'approved', review_note = ?, reviewed_by = ?, reviewed_at = NOW(3)
           WHERE id = ?`,
          [note ?? null, adminUserId, reqRow.id],
        )

        await conn.execute(
          `INSERT INTO seller_categories (seller_id, category_id, status, approved_by, approved_at, revoked_by, revoked_at, revocation_reason)
           VALUES (?, ?, 'approved', ?, NOW(3), NULL, NULL, NULL)
           ON DUPLICATE KEY UPDATE
             status = 'approved',
             approved_by = VALUES(approved_by),
             approved_at = VALUES(approved_at),
             revoked_by = NULL,
             revoked_at = NULL,
             revocation_reason = NULL`,
          [reqRow.sellerId, reqRow.categoryId, adminUserId],
        )

        await createNotification(conn, {
          userId: reqRow.sellerUserId,
          type: 'category_request_approved',
          title: 'Category permission approved',
          body: `You are now approved to list and sell products in "${reqRow.categoryName}".`,
          entityType: 'seller_category_request',
          entityId: reqRow.id,
        })

        await recordAuditLog(conn, {
          actorId: adminUserId,
          action: 'admin.category_request_approved',
          entityType: 'seller_category_request',
          entityId: reqRow.id,
          metadata: { sellerId: reqRow.sellerId, categoryId: reqRow.categoryId, requestType: reqRow.requestType },
        })
      })

      return this.getAdminCategoryRequestDetail(requestId)
    },

    async rejectAdditionalRequest(adminUserId, requestId, { reason }) {
      await withTransaction(pool, async (conn) => {
        const [[reqRow]] = await conn.query(
          `SELECT scr.id, scr.seller_id AS sellerId, scr.category_id AS categoryId, scr.status,
                  scr.request_type AS requestType,
                  sp.user_id AS sellerUserId,
                  c.name AS categoryName
           FROM seller_category_requests scr
           INNER JOIN seller_profiles sp ON sp.id = scr.seller_id
           INNER JOIN categories c ON c.id = scr.category_id
           WHERE scr.id = ?
           LIMIT 1 FOR UPDATE`,
          [requestId],
        )
        if (!reqRow) throw createError(404, 'category_request_not_found', 'Category request not found.')
        if (reqRow.status !== 'pending') {
          throw createError(409, 'invalid_state', 'Only pending category requests can be rejected.')
        }

        await conn.execute(
          `UPDATE seller_category_requests
           SET status = 'rejected', review_note = ?, reviewed_by = ?, reviewed_at = NOW(3)
           WHERE id = ?`,
          [reason, adminUserId, reqRow.id],
        )

        await createNotification(conn, {
          userId: reqRow.sellerUserId,
          type: 'category_request_rejected',
          title: 'Category request rejected',
          body: `Your request for "${reqRow.categoryName}" was rejected: ${reason}`,
          entityType: 'seller_category_request',
          entityId: reqRow.id,
        })

        await recordAuditLog(conn, {
          actorId: adminUserId,
          action: 'admin.category_request_rejected',
          entityType: 'seller_category_request',
          entityId: reqRow.id,
          metadata: { sellerId: reqRow.sellerId, categoryId: reqRow.categoryId, reason },
        })
      })

      return this.getAdminCategoryRequestDetail(requestId)
    },

    async getAdminSellerCategories(sellerId) {
      const [[seller]] = await pool.query(
        `SELECT id, store_name AS storeName, kyc_status AS kycStatus FROM seller_profiles WHERE id = ? LIMIT 1`,
        [sellerId],
      )
      if (!seller) throw createError(404, 'seller_not_found', 'Seller not found.')
      const [permissions, requests] = await Promise.all([
        listAllSellerCategoryPermissions(pool, sellerId),
        listSellerCategoryRequests(pool, sellerId),
      ])
      return { seller, permissions, requests }
    },

    async revokeSellerCategory(adminUserId, sellerId, categoryId, { reason }) {
      await withTransaction(pool, async (conn) => {
        // Consistent lock ordering: seller_profiles -> seller_categories -> products
        const [[seller]] = await conn.query(
          `SELECT sp.id, sp.user_id AS sellerUserId, sp.store_name AS storeName
           FROM seller_profiles sp WHERE sp.id = ? LIMIT 1 FOR UPDATE`,
          [sellerId],
        )
        if (!seller) throw createError(404, 'seller_not_found', 'Seller not found.')

        const [[perm]] = await conn.query(
          `SELECT sc.id, sc.status, c.name AS categoryName
           FROM seller_categories sc
           INNER JOIN categories c ON c.id = sc.category_id
           WHERE sc.seller_id = ? AND sc.category_id = ?
           LIMIT 1 FOR UPDATE`,
          [sellerId, categoryId],
        )
        if (!perm) throw createError(404, 'permission_not_found', 'Seller category permission not found.')
        if (perm.status === 'revoked') {
          throw createError(409, 'already_revoked', 'Category permission is already revoked.')
        }

        await conn.execute(
          `UPDATE seller_categories
           SET status = 'revoked', revoked_by = ?, revoked_at = NOW(3), revocation_reason = ?
           WHERE id = ?`,
          [adminUserId, reason, perm.id],
        )

        // Lock and unpublish affected products in this category (never auto-republished on restore)
        const [affectedProducts] = await conn.query(
          `SELECT id FROM products WHERE seller_id = ? AND category_id = ? AND published_at IS NOT NULL FOR UPDATE`,
          [sellerId, categoryId],
        )
        if (affectedProducts.length > 0) {
          await conn.execute(
            `UPDATE products SET published_at = NULL WHERE seller_id = ? AND category_id = ? AND published_at IS NOT NULL`,
            [sellerId, categoryId],
          )
        }

        await createNotification(conn, {
          userId: seller.sellerUserId,
          type: 'category_permission_revoked',
          title: 'Category permission revoked',
          body: `Your permission to sell in "${perm.categoryName}" was revoked: ${reason}`,
          entityType: 'seller_category',
          entityId: perm.id,
        })

        await recordAuditLog(conn, {
          actorId: adminUserId,
          action: 'admin.category_permission_revoked',
          entityType: 'seller_category',
          entityId: perm.id,
          metadata: {
            sellerId,
            categoryId,
            reason,
            unpublishedProductCount: affectedProducts.length,
          },
        })
      })

      return this.getAdminSellerCategories(sellerId)
    },
  }
}
