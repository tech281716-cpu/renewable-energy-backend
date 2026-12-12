import { changeUserPassword } from '../../services/account-shared.service.js'
import { createPrivateStorage } from '../../services/storage/private-storage.js'
import { recordAuditLog } from '../audit/audit.repository.js'
import { REQUIRED_KYC_DOCUMENTS, REVIEWABLE_KYC_STATES, evaluateSellerCompleteness } from '../kyc/kyc.constants.js'
import { createNotification } from '../notifications/notifications.repository.js'
import {
  listAllSellerCategoryPermissions,
  listSellerCategoryRequests,
} from '../seller-categories/seller-categories.service.js'
import { listSellerDocumentsMetadata } from '../seller/seller.repository.js'
import {
  findAdminOrderDetailById,
  findAdminSellerDetailById,
  findAdminSellerDocumentForContent,
  findAdminSellerForReviewForUpdate,
  findAdminUserById,
  getAdminDashboardData,
  getAdminSettingsMap,
  insertBrand,
  insertCategory,
  insertSubsidyScheme,
  listAdminAuditLogsPaginated,
  listAdminOrdersPaginated,
  listAdminPaymentsPaginated,
  listAdminProductsPaginated,
  listAdminSellersPaginated,
  listAdminUsersPaginated,
  listAllBrands,
  listAllCategories,
  listSubsidySchemes,
  patchBrand,
  patchCategory,
  patchSubsidyScheme,
  updateSellerReviewDecision,
  updateUserStatusTransactional,
  upsertAdminCommissionSetting,
} from './admin.repository.js'

function createHttpError(status, code, publicMessage) {
  const err = new Error(publicMessage)
  err.status = status
  err.code = code
  err.publicMessage = publicMessage
  return err
}

function toSlug(value) {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
}

export function createAdminService(pool, { storage = createPrivateStorage() } = {}) {
  async function reviewSellerDecision(
    adminId,
    sellerId,
    { targetStatus, reviewNote = null, expectedSubmissionVersion = null, categoryDecisions = [] },
  ) {
    const conn = await pool.getConnection()
    try {
      await conn.beginTransaction()
      const seller = await findAdminSellerForReviewForUpdate(conn, sellerId)
      if (!seller) {
        await conn.rollback()
        throw createHttpError(404, 'seller_not_found', 'Seller not found.')
      }
      if (seller.userStatus !== 'active') {
        await conn.rollback()
        throw createHttpError(409, 'seller_account_suspended', 'Suspended seller accounts cannot be reviewed or approved.')
      }
      if (!REVIEWABLE_KYC_STATES.has(seller.kycStatus)) {
        await conn.rollback()
        throw createHttpError(
          409,
          'invalid_state_transition',
          `Cannot transition seller KYC from "${seller.kycStatus}" to "${targetStatus}".`,
        )
      }
      if (
        expectedSubmissionVersion !== null &&
        expectedSubmissionVersion !== undefined &&
        Number(expectedSubmissionVersion) !== Number(seller.kycSubmissionVersion || 0)
      ) {
        await conn.rollback()
        throw createHttpError(
          409,
          'stale_revision',
          'Seller KYC submission revision changed since you opened it. Refresh and review again.',
        )
      }

      if (targetStatus === 'approved') {
        const docs = await listSellerDocumentsMetadata(conn, seller.id)
        const completeness = evaluateSellerCompleteness(seller, docs)
        if (!completeness.readyToSubmit) {
          await conn.rollback()
          throw createHttpError(422, 'incomplete_application', 'Cannot approve an incomplete seller application.')
        }

        const [pendingReqs] = await conn.query(
          `SELECT scr.id, scr.category_id AS categoryId, c.active AS categoryActive
           FROM seller_category_requests scr
           INNER JOIN categories c ON c.id = scr.category_id
           WHERE scr.seller_id = ? AND scr.request_type = 'initial' AND scr.status = 'pending'
             AND scr.kyc_submission_version = ?
           FOR UPDATE`,
          [seller.id, Number(seller.kycSubmissionVersion || 0)],
        )
        if (pendingReqs.length === 0) {
          await conn.rollback()
          throw createHttpError(422, 'missing_category_requests', 'Seller must have pending requested categories for this submission.')
        }

        const decisionMap = new Map()
        for (const d of categoryDecisions) {
          decisionMap.set(Number(d.categoryId), d)
        }
        for (const reqRow of pendingReqs) {
          const dec = decisionMap.get(Number(reqRow.categoryId))
          if (!dec) {
            await conn.rollback()
            throw createHttpError(422, 'incomplete_category_decisions', 'Every requested category must be explicitly approved or rejected.')
          }
          if (dec.decision === 'rejected' && (!dec.reason || dec.reason.trim().length < 5)) {
            await conn.rollback()
            throw createHttpError(422, 'rejection_reason_required', 'Provide a clear reason (min 5 characters) for each rejected category.')
          }
          if (dec.decision === 'approved' && !reqRow.categoryActive) {
            await conn.rollback()
            throw createHttpError(422, 'invalid_category', 'Cannot approve an inactive product category.')
          }
        }

        const approvedCount = pendingReqs.filter((r) => decisionMap.get(Number(r.categoryId))?.decision === 'approved').length
        if (approvedCount === 0) {
          await conn.rollback()
          throw createHttpError(422, 'at_least_one_category_required', 'At least one requested category must be approved to approve KYC.')
        }

        for (const reqRow of pendingReqs) {
          const dec = decisionMap.get(Number(reqRow.categoryId))
          if (dec.decision === 'approved') {
            await conn.execute(
              `UPDATE seller_category_requests SET status = 'approved', review_note = ?, reviewed_by = ?, reviewed_at = NOW(3) WHERE id = ?`,
              [dec.reason || null, adminId, reqRow.id],
            )
            await conn.execute(
              `INSERT INTO seller_categories (seller_id, category_id, status, approved_by, approved_at, revoked_by, revoked_at, revocation_reason)
               VALUES (?, ?, 'approved', ?, NOW(3), NULL, NULL, NULL)
               ON DUPLICATE KEY UPDATE
                 status = 'approved', approved_by = VALUES(approved_by), approved_at = VALUES(approved_at),
                 revoked_by = NULL, revoked_at = NULL, revocation_reason = NULL`,
              [seller.id, reqRow.categoryId, adminId],
            )
          } else {
            await conn.execute(
              `UPDATE seller_category_requests SET status = 'rejected', review_note = ?, reviewed_by = ?, reviewed_at = NOW(3) WHERE id = ?`,
              [dec.reason.trim(), adminId, reqRow.id],
            )
          }
        }
      } else {
        await conn.execute(
          `UPDATE seller_category_requests
           SET status = 'rejected', review_note = ?, reviewed_by = ?, reviewed_at = NOW(3)
           WHERE seller_id = ? AND request_type = 'initial' AND status = 'pending' AND kyc_submission_version = ?`,
          [reviewNote || 'KYC application not approved.', adminId, seller.id, Number(seller.kycSubmissionVersion || 0)],
        )
      }

      await updateSellerReviewDecision(conn, {
        sellerId: seller.id,
        kycStatus: targetStatus,
        adminId,
        reviewNote,
      })

      const notifMap = {
        approved: {
          type: 'kyc_approved',
          title: 'Seller verification approved',
          body: `Your store "${seller.storeName}" has been approved. Selling eligibility is now active.`,
          action: 'admin.seller_kyc_approved',
        },
        needs_info: {
          type: 'kyc_needs_info',
          title: 'Additional verification information requested',
          body: `Action needed for "${seller.storeName}": ${reviewNote}`,
          action: 'admin.seller_kyc_needs_info',
        },
        rejected: {
          type: 'kyc_rejected',
          title: 'Seller verification rejected',
          body: `Verification for "${seller.storeName}" was rejected: ${reviewNote}`,
          action: 'admin.seller_kyc_rejected',
        },
      }
      const meta = notifMap[targetStatus]

      await createNotification(conn, {
        userId: seller.userId,
        type: meta.type,
        title: meta.title,
        body: meta.body,
        entityType: 'seller_profile',
        entityId: seller.id,
      })
      await recordAuditLog(conn, {
        actorId: adminId,
        action: meta.action,
        entityType: 'seller_profile',
        entityId: seller.id,
        metadata: { fromStatus: seller.kycStatus, toStatus: targetStatus },
      })
      await conn.commit()
    } catch (err) {
      await conn.rollback().catch(() => {})
      throw err
    } finally {
      conn.release()
    }

    return this.getSellerDetail(sellerId)
  }

  return {
    getDashboard() {
      return getAdminDashboardData(pool)
    },

    listUsers(query) {
      return listAdminUsersPaginated(pool, query)
    },

    async getUserDetail(userId) {
      const user = await findAdminUserById(pool, userId)
      if (!user) throw createHttpError(404, 'user_not_found', 'User not found.')
      return { user }
    },

    async updateUserStatus(adminId, targetUserId, { status, reason }) {
      if (Number(adminId) === Number(targetUserId)) {
        throw createHttpError(403, 'self_suspension_forbidden', 'Administrators cannot suspend or modify their own account status.')
      }

      const target = await findAdminUserById(pool, targetUserId)
      if (!target) throw createHttpError(404, 'user_not_found', 'User not found.')

      if (target.role === 'admin') {
        throw createHttpError(403, 'admin_account_protected', 'Administrator accounts cannot be suspended via the dashboard.')
      }

      const conn = await pool.getConnection()
      try {
        await conn.beginTransaction()
        await updateUserStatusTransactional(conn, targetUserId, status)
        await recordAuditLog(conn, {
          actorId: adminId,
          action: status === 'suspended' ? 'admin.user_suspended' : 'admin.user_reactivated',
          entityType: 'user',
          entityId: targetUserId,
          metadata: { status, reason, targetRole: target.role, sessionsRevoked: status === 'suspended' },
        })
        await conn.commit()
      } catch (err) {
        await conn.rollback().catch(() => {})
        throw err
      } finally {
        conn.release()
      }

      const user = await findAdminUserById(pool, targetUserId)
      return { user }
    },

    listSellers(query) {
      return listAdminSellersPaginated(pool, query)
    },

    async getSellerDetail(sellerId) {
      const seller = await findAdminSellerDetailById(pool, sellerId)
      if (!seller) throw createHttpError(404, 'seller_not_found', 'Seller not found.')
      const [categoryRequests, categoryPermissions] = await Promise.all([
        listSellerCategoryRequests(pool, seller.id),
        listAllSellerCategoryPermissions(pool, seller.id),
      ])
      const completeness = evaluateSellerCompleteness(seller, seller.documents)
      return {
        seller: {
          ...seller,
          kycSubmissionVersion: Number(seller.kycSubmissionVersion || 0),
          completeness,
          requiredDocuments: REQUIRED_KYC_DOCUMENTS,
          categoryRequests,
          categoryPermissions,
        },
      }
    },

    async getSellerDocumentContent(adminId, sellerId, documentId, requestMeta = {}) {
      const doc = await findAdminSellerDocumentForContent(pool, sellerId, documentId)
      if (!doc) {
        await recordAuditLog(pool, {
          actorId: adminId,
          action: 'admin.kyc_document_access_denied',
          entityType: 'seller_document',
          entityId: documentId,
          metadata: { sellerId },
          ipAddress: requestMeta.ipAddress,
          userAgent: requestMeta.userAgent,
        })
        throw createHttpError(404, 'document_not_found', 'Document not found for this seller.')
      }
      const readRes = storage.readByPurpose
        ? await storage.readByPurpose({ purpose: 'seller_kyc', objectKey: doc.objectKey })
        : { buffer: await storage.readDocument(doc.objectKey) }
      await recordAuditLog(pool, {
        actorId: adminId,
        action: 'admin.kyc_document_viewed',
        entityType: 'seller_document',
        entityId: doc.id,
        metadata: { sellerId, docType: doc.docType },
        ipAddress: requestMeta.ipAddress,
        userAgent: requestMeta.userAgent,
      })
      return {
        buffer: readRes.buffer,
        mimeType: doc.mimeType,
        safeFilename: `seller-${sellerId}-${doc.docType}-${doc.id}.${doc.mimeType === 'application/pdf' ? 'pdf' : doc.mimeType === 'image/png' ? 'png' : 'jpg'}`,
      }
    },

    approveSeller(adminId, sellerId, { note = null, expectedSubmissionVersion, categoryDecisions = [] } = {}) {
      return reviewSellerDecision.call(this, adminId, sellerId, {
        targetStatus: 'approved',
        reviewNote: note,
        expectedSubmissionVersion,
        categoryDecisions,
      })
    },

    requestSellerInfo(adminId, sellerId, { reason, expectedSubmissionVersion = null }) {
      return reviewSellerDecision.call(this, adminId, sellerId, {
        targetStatus: 'needs_info',
        reviewNote: reason,
        expectedSubmissionVersion,
      })
    },

    rejectSeller(adminId, sellerId, { reason, expectedSubmissionVersion = null }) {
      return reviewSellerDecision.call(this, adminId, sellerId, {
        targetStatus: 'rejected',
        reviewNote: reason,
        expectedSubmissionVersion,
      })
    },

    listProducts(query) {
      return listAdminProductsPaginated(pool, query)
    },

    async listCategories() {
      const items = await listAllCategories(pool)
      return { items }
    },

    async createCategory(adminId, input) {
      const slug = input.slug || toSlug(input.name)
      try {
        const category = await insertCategory(pool, { ...input, slug })
        await recordAuditLog(pool, {
          actorId: adminId,
          action: 'admin.category_created',
          entityType: 'category',
          entityId: category.id,
          metadata: { slug },
        })
        return { category }
      } catch (err) {
        if (err?.code === 'ER_DUP_ENTRY' || err?.errno === 1062) {
          throw createHttpError(409, 'duplicate_slug', 'A category with this slug already exists.')
        }
        throw err
      }
    },

    async updateCategory(adminId, categoryId, patch) {
      try {
        const category = await patchCategory(pool, categoryId, patch)
        if (!category) throw createHttpError(404, 'category_not_found', 'Category not found.')
        await recordAuditLog(pool, {
          actorId: adminId,
          action: 'admin.category_updated',
          entityType: 'category',
          entityId: categoryId,
          metadata: { active: category.active },
        })
        return { category }
      } catch (err) {
        if (err?.code === 'ER_DUP_ENTRY' || err?.errno === 1062) {
          throw createHttpError(409, 'duplicate_slug', 'A category with this slug already exists.')
        }
        throw err
      }
    },

    async listBrands() {
      const items = await listAllBrands(pool)
      return { items }
    },

    async createBrand(adminId, input) {
      const slug = input.slug || toSlug(input.name)
      try {
        const brand = await insertBrand(pool, { ...input, slug })
        await recordAuditLog(pool, {
          actorId: adminId,
          action: 'admin.brand_created',
          entityType: 'brand',
          entityId: brand.id,
          metadata: { slug },
        })
        return { brand }
      } catch (err) {
        if (err?.code === 'ER_DUP_ENTRY' || err?.errno === 1062) {
          throw createHttpError(409, 'duplicate_brand', 'A brand with this name or slug already exists.')
        }
        throw err
      }
    },

    async updateBrand(adminId, brandId, patch) {
      try {
        const brand = await patchBrand(pool, brandId, patch)
        if (!brand) throw createHttpError(404, 'brand_not_found', 'Brand not found.')
        await recordAuditLog(pool, {
          actorId: adminId,
          action: 'admin.brand_updated',
          entityType: 'brand',
          entityId: brandId,
          metadata: { active: brand.active },
        })
        return { brand }
      } catch (err) {
        if (err?.code === 'ER_DUP_ENTRY' || err?.errno === 1062) {
          throw createHttpError(409, 'duplicate_brand', 'A brand with this name or slug already exists.')
        }
        throw err
      }
    },

    listOrders(pagination) {
      return listAdminOrdersPaginated(pool, pagination)
    },

    async getOrderDetail(orderId) {
      const order = await findAdminOrderDetailById(pool, orderId)
      if (!order) throw createHttpError(404, 'order_not_found', 'Order not found.')
      return { order }
    },

    async listSubsidies() {
      const items = await listSubsidySchemes(pool)
      return { items }
    },

    async createSubsidy(adminId, input) {
      const slug = input.slug || toSlug(input.name)
      const conn = await pool.getConnection()
      try {
        await conn.beginTransaction()
        const id = await insertSubsidyScheme(conn, { ...input, slug })
        await recordAuditLog(conn, {
          actorId: adminId,
          action: 'admin.subsidy_created',
          entityType: 'subsidy_scheme',
          entityId: id,
          metadata: { slug },
        })
        await conn.commit()
        const items = await listSubsidySchemes(pool)
        return { subsidy: items.find((s) => s.id === id) }
      } catch (err) {
        await conn.rollback().catch(() => {})
        if (err?.code === 'ER_DUP_ENTRY' || err?.errno === 1062) {
          throw createHttpError(409, 'duplicate_slug', 'A subsidy scheme with this slug already exists.')
        }
        throw err
      } finally {
        conn.release()
      }
    },

    async updateSubsidy(adminId, schemeId, patch) {
      const conn = await pool.getConnection()
      try {
        await conn.beginTransaction()
        const updatedId = await patchSubsidyScheme(conn, schemeId, patch)
        if (!updatedId) {
          await conn.rollback()
          throw createHttpError(404, 'subsidy_not_found', 'Subsidy scheme not found.')
        }
        await recordAuditLog(conn, {
          actorId: adminId,
          action: 'admin.subsidy_updated',
          entityType: 'subsidy_scheme',
          entityId: schemeId,
        })
        await conn.commit()
        const items = await listSubsidySchemes(pool)
        return { subsidy: items.find((s) => s.id === schemeId) }
      } catch (err) {
        await conn.rollback().catch(() => {})
        if (err?.code === 'ER_DUP_ENTRY' || err?.errno === 1062) {
          throw createHttpError(409, 'duplicate_slug', 'A subsidy scheme with this slug already exists.')
        }
        throw err
      } finally {
        conn.release()
      }
    },

    listPayments(pagination) {
      return listAdminPaymentsPaginated(pool, pagination)
    },

    listAuditLogs(query) {
      return listAdminAuditLogsPaginated(pool, query)
    },

    getSettings() {
      return getAdminSettingsMap(pool)
    },

    async updateSettings(adminId, { defaultCommissionBps }) {
      await upsertAdminCommissionSetting(pool, adminId, defaultCommissionBps)
      await recordAuditLog(pool, {
        actorId: adminId,
        action: 'admin.settings_updated',
        entityType: 'settings',
        entityId: 'default_commission_bps',
        metadata: { defaultCommissionBps },
      })
      return getAdminSettingsMap(pool)
    },

    changePassword(adminId, { currentPassword, newPassword }) {
      return changeUserPassword(pool, adminId, {
        currentPassword,
        newPassword,
        auditAction: 'admin.password_changed',
      })
    },
  }
}
