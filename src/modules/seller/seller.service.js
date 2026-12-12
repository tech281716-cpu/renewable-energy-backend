import { changeUserPassword, listUserNotifications, markUserNotificationRead } from '../../services/account-shared.service.js'
import { createPrivateStorage, detectSafeDocumentSignature } from '../../services/storage/private-storage.js'
import { recordAuditLog } from '../audit/audit.repository.js'
import {
  EDITABLE_KYC_STATES,
  MAX_SELLER_DOCUMENTS,
  REQUIRED_KYC_DOCUMENTS,
  evaluateSellerCompleteness,
} from '../kyc/kyc.constants.js'
import { createNotification } from '../notifications/notifications.repository.js'
import { getSellerApprovedCategories } from '../products/product-eligibility.js'
import { listSellerCategoryRequests } from '../seller-categories/seller-categories.service.js'
import {
  countSellerDocuments,
  deleteSellerDocumentRow,
  findSellerDocumentByIdForSeller,
  findSellerOrderDetail,
  findSellerProfileByUserId,
  findSellerProfileForUpdate,
  getSellerDashboardMetrics,
  getSellerEarningsOverview,
  insertSellerDocument,
  listSellerDocumentsMetadata,
  listSellerInventoryPaginated,
  listSellerOrdersPaginated,
  listSellerProductsPaginated,
  replaceSellerDocumentRow,
  submitSellerKycStatus,
  updateSellerBusinessOnboarding,
  updateSellerContactProfile,
} from './seller.repository.js'

function createHttpError(status, code, publicMessage) {
  const err = new Error(publicMessage)
  err.status = status
  err.code = code
  err.publicMessage = publicMessage
  return err
}

export function createSellerService(pool, { storage = createPrivateStorage() } = {}) {
  async function requireSellerProfile(userId) {
    const profile = await findSellerProfileByUserId(pool, userId)
    if (!profile) {
      throw createHttpError(404, 'seller_profile_not_found', 'Seller profile not found.')
    }
    return profile
  }

  function assertEditableKycState(kycStatus) {
    if (!EDITABLE_KYC_STATES.has(kycStatus)) {
      throw createHttpError(
        409,
        'invalid_state_transition',
        `Verification details cannot be modified while KYC status is "${kycStatus}".`,
      )
    }
  }

  return {
    async getDashboard(userId) {
      const profile = await requireSellerProfile(userId)
      const data = await getSellerDashboardMetrics(pool, profile.id, userId)
      return { profile, ...data }
    },

    async getProfile(userId) {
      const profile = await requireSellerProfile(userId)
      return { profile }
    },

    async updateProfile(userId, input) {
      const existing = await requireSellerProfile(userId)
      await updateSellerContactProfile(pool, existing.id, input)
      await recordAuditLog(pool, {
        actorId: userId,
        action: 'seller.profile_updated',
        entityType: 'seller_profile',
        entityId: existing.id,
      })
      const profile = await requireSellerProfile(userId)
      return { profile }
    },

    async getVerification(userId) {
      const profile = await requireSellerProfile(userId)
      const [documents, [availableCategories], categoryRequests, approvedCategories] = await Promise.all([
        listSellerDocumentsMetadata(pool, profile.id),
        pool.query(
          `SELECT id, name, slug, description, sort_order AS sortOrder
           FROM categories WHERE active = TRUE ORDER BY sort_order ASC, name ASC`,
        ),
        listSellerCategoryRequests(pool, profile.id),
        getSellerApprovedCategories(pool, profile.id),
      ])
      const completeness = evaluateSellerCompleteness(profile, documents)

      return {
        kycStatus: profile.kycStatus,
        kycSubmissionVersion: Number(profile.kycSubmissionVersion || 0),
        isEditable: EDITABLE_KYC_STATES.has(profile.kycStatus),
        reviewNote: profile.reviewNote ?? null,
        reviewedAt: profile.reviewedAt ?? null,
        business: {
          storeName: profile.storeName,
          businessName: profile.businessName,
          businessType: profile.businessType,
          gstin: profile.gstin ?? '',
          stateCode: profile.stateCode,
          serviceRegion: profile.serviceRegion ?? '',
          supportEmail: profile.supportEmail ?? '',
          supportPhone: profile.supportPhone ?? '',
        },
        profileCompleteness: {
          completed: completeness.completedFieldsCount,
          total: completeness.totalFieldsCount,
          isComplete: completeness.businessComplete,
          missingFields: completeness.missingFields,
        },
        completeness,
        requiredDocuments: REQUIRED_KYC_DOCUMENTS,
        documents,
        availableCategories,
        categoryRequests,
        approvedCategories,
        uploadEnabled: EDITABLE_KYC_STATES.has(profile.kycStatus),
        demoNotice: 'Demo verification uses synthetic sample documents only and does not perform live government or bank checks.',
      }
    },

    async updateVerificationBusiness(userId, input) {
      const conn = await pool.getConnection()
      try {
        await conn.beginTransaction()
        const profile = await findSellerProfileForUpdate(conn, userId)
        if (!profile) throw createHttpError(404, 'seller_profile_not_found', 'Seller profile not found.')
        assertEditableKycState(profile.kycStatus)

        await updateSellerBusinessOnboarding(conn, profile.id, input)
        await recordAuditLog(conn, {
          actorId: userId,
          action: 'seller.kyc_business_updated',
          entityType: 'seller_profile',
          entityId: profile.id,
        })
        await conn.commit()
      } catch (err) {
        await conn.rollback().catch(() => {})
        throw err
      } finally {
        conn.release()
      }

      return this.getVerification(userId)
    },

    async uploadDocument(userId, { docType, file }) {
      const profile = await requireSellerProfile(userId)
      assertEditableKycState(profile.kycStatus)

      const detected = detectSafeDocumentSignature(file.buffer)
      if (!detected) {
        throw createHttpError(422, 'invalid_file_type', 'Only valid PDF, PNG, or JPEG documents are allowed.')
      }

      const currentCount = await countSellerDocuments(pool, profile.id)
      if (currentCount >= MAX_SELLER_DOCUMENTS) {
        throw createHttpError(422, 'document_limit_reached', `Maximum ${MAX_SELLER_DOCUMENTS} documents allowed per seller.`)
      }

      const objectKey = await storage.saveKycDocument({
        sellerId: profile.id,
        buffer: file.buffer,
        ext: detected.ext,
      })

      try {
        const docId = await insertSellerDocument(pool, {
          sellerId: profile.id,
          docType,
          objectKey,
          originalFilename: file.originalFilename,
          mimeType: detected.mimeType,
          sizeBytes: file.buffer.length,
        })
        await recordAuditLog(pool, {
          actorId: userId,
          action: 'seller.kyc_document_uploaded',
          entityType: 'seller_document',
          entityId: docId,
          metadata: { docType, mimeType: detected.mimeType, sizeBytes: file.buffer.length },
        })
        const documents = await listSellerDocumentsMetadata(pool, profile.id)
        return { document: documents.find((d) => d.id === docId), documents }
      } catch (err) {
        await storage.deleteDocument(objectKey).catch(() => {})
        throw err
      }
    },

    async replaceDocument(userId, documentId, { docType, file }) {
      const profile = await requireSellerProfile(userId)
      assertEditableKycState(profile.kycStatus)

      const existing = await findSellerDocumentByIdForSeller(pool, documentId, profile.id)
      if (!existing) throw createHttpError(404, 'document_not_found', 'Document not found.')

      const detected = detectSafeDocumentSignature(file.buffer)
      if (!detected) {
        throw createHttpError(422, 'invalid_file_type', 'Only valid PDF, PNG, or JPEG documents are allowed.')
      }

      const newObjectKey = await storage.saveKycDocument({
        sellerId: profile.id,
        buffer: file.buffer,
        ext: detected.ext,
      })

      try {
        const updated = await replaceSellerDocumentRow(pool, {
          documentId,
          sellerId: profile.id,
          docType,
          objectKey: newObjectKey,
          originalFilename: file.originalFilename,
          mimeType: detected.mimeType,
          sizeBytes: file.buffer.length,
        })
        if (!updated) {
          throw createHttpError(404, 'document_not_found', 'Document not found.')
        }
        await recordAuditLog(pool, {
          actorId: userId,
          action: 'seller.kyc_document_replaced',
          entityType: 'seller_document',
          entityId: documentId,
          metadata: { docType, mimeType: detected.mimeType, sizeBytes: file.buffer.length },
        })
      } catch (err) {
        await storage.deleteDocument(newObjectKey).catch(() => {})
        throw err
      }

      // Preserve old file until DB update succeeds; clean up old file best-effort afterward
      await storage.deleteDocument(existing.objectKey).catch(() => {})
      const documents = await listSellerDocumentsMetadata(pool, profile.id)
      return { document: documents.find((d) => d.id === documentId), documents }
    },

    async deleteDocument(userId, documentId) {
      const profile = await requireSellerProfile(userId)
      assertEditableKycState(profile.kycStatus)

      const existing = await findSellerDocumentByIdForSeller(pool, documentId, profile.id)
      if (!existing) throw createHttpError(404, 'document_not_found', 'Document not found.')

      const deleted = await deleteSellerDocumentRow(pool, documentId, profile.id)
      if (!deleted) throw createHttpError(404, 'document_not_found', 'Document not found.')

      await storage.deleteDocument(existing.objectKey).catch(() => {})
      await recordAuditLog(pool, {
        actorId: userId,
        action: 'seller.kyc_document_deleted',
        entityType: 'seller_document',
        entityId: documentId,
        metadata: { docType: existing.docType },
      })
      return { deleted: true }
    },

    async getDocumentContent(userId, documentId, requestMeta = {}) {
      const profile = await requireSellerProfile(userId)
      const doc = await findSellerDocumentByIdForSeller(pool, documentId, profile.id)
      if (!doc) {
        await recordAuditLog(pool, {
          actorId: userId,
          action: 'seller.kyc_document_access_denied',
          entityType: 'seller_document',
          entityId: documentId,
          metadata: { sellerId: profile.id },
          ipAddress: requestMeta.ipAddress,
          userAgent: requestMeta.userAgent,
        })
        throw createHttpError(404, 'document_not_found', 'Document not found.')
      }
      const readRes = storage.readByPurpose
        ? await storage.readByPurpose({ purpose: 'seller_kyc', objectKey: doc.objectKey })
        : { buffer: await storage.readDocument(doc.objectKey) }
      await recordAuditLog(pool, {
        actorId: userId,
        action: 'seller.kyc_document_viewed',
        entityType: 'seller_document',
        entityId: doc.id,
        metadata: { docType: doc.docType },
        ipAddress: requestMeta.ipAddress,
        userAgent: requestMeta.userAgent,
      })
      return {
        buffer: readRes.buffer,
        mimeType: doc.mimeType,
        safeFilename: `kyc-${doc.docType}-${doc.id}.${doc.mimeType === 'application/pdf' ? 'pdf' : doc.mimeType === 'image/png' ? 'png' : 'jpg'}`,
      }
    },

    async submitVerification(userId, { categoryIds = [] } = {}) {
      if (!Array.isArray(categoryIds) || categoryIds.length === 0) {
        throw createHttpError(422, 'missing_categories', 'Select at least one product category to sell in.')
      }
      const uniqueIds = [...new Set(categoryIds.map(Number))]
      if (uniqueIds.length !== categoryIds.length) {
        throw createHttpError(422, 'duplicate_categories', 'Duplicate category selections are not allowed.')
      }

      const conn = await pool.getConnection()
      try {
        await conn.beginTransaction()
        const profile = await findSellerProfileForUpdate(conn, userId)
        if (!profile) throw createHttpError(404, 'seller_profile_not_found', 'Seller profile not found.')
        if (profile.userStatus !== 'active') {
          throw createHttpError(403, 'account_suspended', 'Suspended accounts cannot submit verification.')
        }
        assertEditableKycState(profile.kycStatus)

        const [validCats] = await conn.query(
          `SELECT id, active FROM categories WHERE id IN (?)`,
          [uniqueIds],
        )
        const activeCatIds = new Set(validCats.filter((c) => c.active).map((c) => Number(c.id)))
        if (validCats.length !== uniqueIds.length || uniqueIds.some((id) => !activeCatIds.has(id))) {
          throw createHttpError(422, 'invalid_category', 'All requested categories must exist and be active.')
        }

        const documents = await listSellerDocumentsMetadata(conn, profile.id)
        const completeness = evaluateSellerCompleteness(profile, documents)
        if (!completeness.readyToSubmit) {
          throw createHttpError(
            422,
            'incomplete_verification',
            'Complete all required business fields and upload all 4 required sample documents before submitting.',
          )
        }

        const nextVersion = Number(profile.kycSubmissionVersion || 0) + 1
        await submitSellerKycStatus(conn, profile.id, nextVersion)

        // Supersede prior initial category requests so full history is preserved
        await conn.execute(
          `UPDATE seller_category_requests
           SET status = 'superseded'
           WHERE seller_id = ? AND request_type = 'initial' AND status IN ('pending', 'rejected')`,
          [profile.id],
        )

        for (const catId of uniqueIds) {
          await conn.execute(
            `INSERT INTO seller_category_requests (seller_id, category_id, request_type, status, kyc_submission_version, submitted_at)
             VALUES (?, ?, 'initial', 'pending', ?, NOW(3))`,
            [profile.id, catId, nextVersion],
          )
        }

        await createNotification(conn, {
          userId,
          type: 'kyc_submitted',
          title: 'Verification application submitted',
          body: `Your verification application for ${profile.storeName} has been submitted for administrator review.`,
          entityType: 'seller_profile',
          entityId: profile.id,
        })
        await recordAuditLog(conn, {
          actorId: userId,
          action: 'seller.kyc_submitted',
          entityType: 'seller_profile',
          entityId: profile.id,
          metadata: { fromStatus: profile.kycStatus, toStatus: 'submitted', kycSubmissionVersion: nextVersion, categoryIds: uniqueIds },
        })
        await conn.commit()
      } catch (err) {
        await conn.rollback().catch(() => {})
        throw err
      } finally {
        conn.release()
      }

      return this.getVerification(userId)
    },

    async listProducts(userId, query) {
      const profile = await requireSellerProfile(userId)
      return listSellerProductsPaginated(pool, profile.id, query)
    },

    async listInventory(userId, pagination) {
      const profile = await requireSellerProfile(userId)
      return listSellerInventoryPaginated(pool, profile.id, pagination)
    },

    async listOrders(userId, pagination) {
      const profile = await requireSellerProfile(userId)
      return listSellerOrdersPaginated(pool, profile.id, pagination)
    },

    async getOrderDetail(userId, sellerOrderId) {
      const profile = await requireSellerProfile(userId)
      const order = await findSellerOrderDetail(pool, profile.id, sellerOrderId)
      if (!order) throw createHttpError(404, 'order_not_found', 'Seller order not found.')
      return { order }
    },

    async getEarnings(userId) {
      const profile = await requireSellerProfile(userId)
      return getSellerEarningsOverview(pool, profile.id)
    },

    listNotifications(userId, pagination) {
      return listUserNotifications(pool, userId, pagination)
    },

    markNotificationRead(userId, notificationId) {
      return markUserNotificationRead(pool, userId, notificationId)
    },

    changePassword(userId, { currentPassword, newPassword }) {
      return changeUserPassword(pool, userId, {
        currentPassword,
        newPassword,
        auditAction: 'seller.password_changed',
      })
    },
  }
}
