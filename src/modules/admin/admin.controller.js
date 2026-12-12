import { parseWithSchema } from '../auth/auth.validators.js'
import { clearSessionCookie } from '../auth/session.js'
import { changePasswordSchema, paginationQuerySchema, parsePositiveIntId } from '../buyer/buyer.validators.js'
import { adminOverrideSchema } from '../orders/fulfilment.validators.js'
import {
  adminApproveCategoryRequestSchema,
  adminApproveProductSchema,
  adminApproveSellerSchema,
  adminAuditQuerySchema,
  adminCategoryRequestsQuerySchema,
  adminDecisionReasonOnlySchema,
  adminProductDecisionReasonSchema,
  adminProductsQuerySchema,
  adminSellerDecisionReasonSchema,
  adminSellersQuerySchema,
  adminSubsidyReviewSchema,
  adminUsersQuerySchema,
  brandCreateSchema,
  brandUpdateSchema,
  categoryCreateSchema,
  categoryUpdateSchema,
  subsidyCreateSchema,
  subsidyUpdateSchema,
  updateAdminSettingsSchema,
  updateUserStatusSchema,
} from './admin.validators.js'

export function createAdminController(adminService, adminProductsService, sellerCategoriesService, fulfilmentService) {
  return {
    async dashboard(req, res, next) {
      try {
        const data = await adminService.getDashboard()
        return res.status(200).json({ success: true, data, meta: { requestId: req.id } })
      } catch (err) {
        return next(err)
      }
    },

    async listUsers(req, res, next) {
      try {
        const query = parseWithSchema(adminUsersQuerySchema, req.query)
        const data = await adminService.listUsers(query)
        return res.status(200).json({ success: true, data, meta: { requestId: req.id } })
      } catch (err) {
        return next(err)
      }
    },

    async getUserDetail(req, res, next) {
      try {
        const userId = parsePositiveIntId(req.params.id, 'user')
        const data = await adminService.getUserDetail(userId)
        return res.status(200).json({ success: true, data, meta: { requestId: req.id } })
      } catch (err) {
        return next(err)
      }
    },

    async updateUserStatus(req, res, next) {
      try {
        const targetId = parsePositiveIntId(req.params.id, 'user')
        const input = parseWithSchema(updateUserStatusSchema, req.body)
        const data = await adminService.updateUserStatus(req.auth.user.id, targetId, input)
        return res.status(200).json({ success: true, data, meta: { requestId: req.id } })
      } catch (err) {
        return next(err)
      }
    },

    async listSellers(req, res, next) {
      try {
        const query = parseWithSchema(adminSellersQuerySchema, req.query)
        const data = await adminService.listSellers(query)
        return res.status(200).json({ success: true, data, meta: { requestId: req.id } })
      } catch (err) {
        return next(err)
      }
    },

    async getSellerDetail(req, res, next) {
      try {
        const sellerId = parsePositiveIntId(req.params.id, 'seller')
        const data = await adminService.getSellerDetail(sellerId)
        return res.status(200).json({ success: true, data, meta: { requestId: req.id } })
      } catch (err) {
        return next(err)
      }
    },

    async getSellerDocumentContent(req, res, next) {
      try {
        const sellerId = parsePositiveIntId(req.params.id, 'seller')
        const documentId = parsePositiveIntId(req.params.documentId, 'document')
        const file = await adminService.getSellerDocumentContent(req.auth.user.id, sellerId, documentId, {
          ipAddress: req.ip,
          userAgent: req.get('user-agent'),
        })
        res.setHeader('Cache-Control', 'private, no-store')
        res.setHeader('X-Content-Type-Options', 'nosniff')
        res.setHeader('Content-Type', file.mimeType)
        res.setHeader('Content-Disposition', `inline; filename="${file.safeFilename}"`)
        return res.status(200).send(file.buffer)
      } catch (err) {
        return next(err)
      }
    },

    async approveSeller(req, res, next) {
      try {
        const sellerId = parsePositiveIntId(req.params.id, 'seller')
        const input = parseWithSchema(adminApproveSellerSchema, req.body ?? {})
        const data = await adminService.approveSeller(req.auth.user.id, sellerId, input)
        return res.status(200).json({ success: true, data, meta: { requestId: req.id } })
      } catch (err) {
        return next(err)
      }
    },

    async requestSellerInfo(req, res, next) {
      try {
        const sellerId = parsePositiveIntId(req.params.id, 'seller')
        const input = parseWithSchema(adminSellerDecisionReasonSchema, req.body)
        const data = await adminService.requestSellerInfo(req.auth.user.id, sellerId, input)
        return res.status(200).json({ success: true, data, meta: { requestId: req.id } })
      } catch (err) {
        return next(err)
      }
    },

    async rejectSeller(req, res, next) {
      try {
        const sellerId = parsePositiveIntId(req.params.id, 'seller')
        const input = parseWithSchema(adminSellerDecisionReasonSchema, req.body)
        const data = await adminService.rejectSeller(req.auth.user.id, sellerId, input)
        return res.status(200).json({ success: true, data, meta: { requestId: req.id } })
      } catch (err) {
        return next(err)
      }
    },

    async listCategoryRequests(req, res, next) {
      try {
        const query = parseWithSchema(adminCategoryRequestsQuerySchema, req.query)
        const data = await sellerCategoriesService.listAdminCategoryRequests(query)
        return res.status(200).json({ success: true, data, meta: { requestId: req.id } })
      } catch (err) {
        return next(err)
      }
    },

    async getCategoryRequestDetail(req, res, next) {
      try {
        const id = parsePositiveIntId(req.params.id, 'category request')
        const data = await sellerCategoriesService.getAdminCategoryRequestDetail(id)
        return res.status(200).json({ success: true, data, meta: { requestId: req.id } })
      } catch (err) {
        return next(err)
      }
    },

    async approveCategoryRequest(req, res, next) {
      try {
        const id = parsePositiveIntId(req.params.id, 'category request')
        const input = parseWithSchema(adminApproveCategoryRequestSchema, req.body ?? {})
        const data = await sellerCategoriesService.approveAdditionalRequest(req.auth.user.id, id, input)
        return res.status(200).json({ success: true, data, meta: { requestId: req.id } })
      } catch (err) {
        return next(err)
      }
    },

    async rejectCategoryRequest(req, res, next) {
      try {
        const id = parsePositiveIntId(req.params.id, 'category request')
        const input = parseWithSchema(adminDecisionReasonOnlySchema, req.body)
        const data = await sellerCategoriesService.rejectAdditionalRequest(req.auth.user.id, id, input)
        return res.status(200).json({ success: true, data, meta: { requestId: req.id } })
      } catch (err) {
        return next(err)
      }
    },

    async getSellerCategories(req, res, next) {
      try {
        const sellerId = parsePositiveIntId(req.params.id, 'seller')
        const data = await sellerCategoriesService.getAdminSellerCategories(sellerId)
        return res.status(200).json({ success: true, data, meta: { requestId: req.id } })
      } catch (err) {
        return next(err)
      }
    },

    async revokeSellerCategory(req, res, next) {
      try {
        const sellerId = parsePositiveIntId(req.params.id, 'seller')
        const categoryId = parsePositiveIntId(req.params.categoryId, 'category')
        const input = parseWithSchema(adminDecisionReasonOnlySchema, req.body)
        const data = await sellerCategoriesService.revokeSellerCategory(req.auth.user.id, sellerId, categoryId, input)
        return res.status(200).json({ success: true, data, meta: { requestId: req.id } })
      } catch (err) {
        return next(err)
      }
    },

    async listProducts(req, res, next) {
      try {
        const query = parseWithSchema(adminProductsQuerySchema, req.query)
        const data = await adminService.listProducts(query)
        return res.status(200).json({ success: true, data, meta: { requestId: req.id } })
      } catch (err) {
        return next(err)
      }
    },

    async getProductDetail(req, res, next) {
      try {
        const id = parsePositiveIntId(req.params.id, 'product')
        const data = await adminProductsService.getProduct(id)
        return res.status(200).json({ success: true, data, meta: { requestId: req.id } })
      } catch (err) {
        return next(err)
      }
    },

    async getProductImageContent(req, res, next) {
      try {
        const id = parsePositiveIntId(req.params.id, 'product')
        const imageId = parsePositiveIntId(req.params.imageId, 'image')
        const file = await adminProductsService.getProductImageContent(id, imageId)
        res.setHeader('Cache-Control', 'private, no-store')
        res.setHeader('X-Content-Type-Options', 'nosniff')
        res.setHeader('Content-Type', file.mimeType)
        res.setHeader('Content-Disposition', `inline; filename="admin-product-${id}-${imageId}.${file.ext}"`)
        return res.status(200).send(file.buffer)
      } catch (err) {
        return next(err)
      }
    },

    async approveProduct(req, res, next) {
      try {
        const id = parsePositiveIntId(req.params.id, 'product')
        const input = parseWithSchema(adminApproveProductSchema, req.body || {})
        const data = await adminProductsService.approveProduct(req.auth.user.id, id, input)
        return res.status(200).json({ success: true, data, meta: { requestId: req.id } })
      } catch (err) {
        return next(err)
      }
    },

    async rejectProduct(req, res, next) {
      try {
        const id = parsePositiveIntId(req.params.id, 'product')
        const input = parseWithSchema(adminProductDecisionReasonSchema, req.body)
        const data = await adminProductsService.rejectProduct(req.auth.user.id, id, input)
        return res.status(200).json({ success: true, data, meta: { requestId: req.id } })
      } catch (err) {
        return next(err)
      }
    },

    async unpublishProduct(req, res, next) {
      try {
        const id = parsePositiveIntId(req.params.id, 'product')
        const input = parseWithSchema(adminProductDecisionReasonSchema, req.body)
        const data = await adminProductsService.unpublishProduct(req.auth.user.id, id, input)
        return res.status(200).json({ success: true, data, meta: { requestId: req.id } })
      } catch (err) {
        return next(err)
      }
    },

    async archiveProduct(req, res, next) {
      try {
        const id = parsePositiveIntId(req.params.id, 'product')
        const input = parseWithSchema(adminProductDecisionReasonSchema, req.body)
        const data = await adminProductsService.archiveProduct(req.auth.user.id, id, input)
        return res.status(200).json({ success: true, data, meta: { requestId: req.id } })
      } catch (err) {
        return next(err)
      }
    },

    async reviewProductSubsidy(req, res, next) {
      try {
        const id = parsePositiveIntId(req.params.id, 'product')
        const schemeId = parsePositiveIntId(req.params.schemeId, 'subsidy')
        const input = parseWithSchema(adminSubsidyReviewSchema, req.body)
        const data = await adminProductsService.reviewProductSubsidy(req.auth.user.id, id, schemeId, input)
        return res.status(200).json({ success: true, data, meta: { requestId: req.id } })
      } catch (err) {
        return next(err)
      }
    },

    async listCategories(req, res, next) {
      try {
        const data = await adminService.listCategories()
        return res.status(200).json({ success: true, data, meta: { requestId: req.id } })
      } catch (err) {
        return next(err)
      }
    },

    async createCategory(req, res, next) {
      try {
        const input = parseWithSchema(categoryCreateSchema, req.body)
        const data = await adminService.createCategory(req.auth.user.id, input)
        return res.status(201).json({ success: true, data, meta: { requestId: req.id } })
      } catch (err) {
        return next(err)
      }
    },

    async updateCategory(req, res, next) {
      try {
        const id = parsePositiveIntId(req.params.id, 'category')
        const patch = parseWithSchema(categoryUpdateSchema, req.body)
        const data = await adminService.updateCategory(req.auth.user.id, id, patch)
        return res.status(200).json({ success: true, data, meta: { requestId: req.id } })
      } catch (err) {
        return next(err)
      }
    },

    async listBrands(req, res, next) {
      try {
        const data = await adminService.listBrands()
        return res.status(200).json({ success: true, data, meta: { requestId: req.id } })
      } catch (err) {
        return next(err)
      }
    },

    async createBrand(req, res, next) {
      try {
        const input = parseWithSchema(brandCreateSchema, req.body)
        const data = await adminService.createBrand(req.auth.user.id, input)
        return res.status(201).json({ success: true, data, meta: { requestId: req.id } })
      } catch (err) {
        return next(err)
      }
    },

    async updateBrand(req, res, next) {
      try {
        const id = parsePositiveIntId(req.params.id, 'brand')
        const patch = parseWithSchema(brandUpdateSchema, req.body)
        const data = await adminService.updateBrand(req.auth.user.id, id, patch)
        return res.status(200).json({ success: true, data, meta: { requestId: req.id } })
      } catch (err) {
        return next(err)
      }
    },

    async listOrders(req, res, next) {
      try {
        const pagination = parseWithSchema(paginationQuerySchema, req.query)
        const data = await adminService.listOrders(pagination)
        return res.status(200).json({ success: true, data, meta: { requestId: req.id } })
      } catch (err) {
        return next(err)
      }
    },

    async getOrderDetail(req, res, next) {
      try {
        const id = parsePositiveIntId(req.params.id, 'order')
        const data = await adminService.getOrderDetail(id)
        return res.status(200).json({ success: true, data, meta: { requestId: req.id } })
      } catch (err) {
        return next(err)
      }
    },

    async overrideSuborder(req, res, next) {
      try {
        const suborderId = parsePositiveIntId(req.params.id, 'seller order')
        const input = parseWithSchema(adminOverrideSchema, req.body)
        const data = await fulfilmentService.adminOverride(req.auth.user.id, suborderId, input, {
          ipAddress: req.ip || null,
          userAgent: req.get('user-agent') || null,
        })
        return res.status(200).json({ success: true, data, meta: { requestId: req.id } })
      } catch (err) {
        return next(err)
      }
    },

    async runFulfilmentJobs(req, res, next) {
      try {
        const sla = await fulfilmentService.flagOverdueUnacceptedSuborders()
        const autoComplete = await fulfilmentService.autoCompleteDeliveredSuborders()
        return res.status(200).json({
          success: true,
          data: { slaFlag: sla, autoComplete },
          meta: { requestId: req.id },
        })
      } catch (err) {
        return next(err)
      }
    },

    async listSubsidies(req, res, next) {
      try {
        const data = await adminService.listSubsidies()
        return res.status(200).json({ success: true, data, meta: { requestId: req.id } })
      } catch (err) {
        return next(err)
      }
    },

    async createSubsidy(req, res, next) {
      try {
        const input = parseWithSchema(subsidyCreateSchema, req.body)
        const data = await adminService.createSubsidy(req.auth.user.id, input)
        return res.status(201).json({ success: true, data, meta: { requestId: req.id } })
      } catch (err) {
        return next(err)
      }
    },

    async updateSubsidy(req, res, next) {
      try {
        const id = parsePositiveIntId(req.params.id, 'subsidy')
        const patch = parseWithSchema(subsidyUpdateSchema, req.body)
        const data = await adminService.updateSubsidy(req.auth.user.id, id, patch)
        return res.status(200).json({ success: true, data, meta: { requestId: req.id } })
      } catch (err) {
        return next(err)
      }
    },

    async listPayments(req, res, next) {
      try {
        const pagination = parseWithSchema(paginationQuerySchema, req.query)
        const data = await adminService.listPayments(pagination)
        return res.status(200).json({ success: true, data, meta: { requestId: req.id } })
      } catch (err) {
        return next(err)
      }
    },

    async listAuditLogs(req, res, next) {
      try {
        const query = parseWithSchema(adminAuditQuerySchema, req.query)
        const data = await adminService.listAuditLogs(query)
        return res.status(200).json({ success: true, data, meta: { requestId: req.id } })
      } catch (err) {
        return next(err)
      }
    },

    async getSettings(req, res, next) {
      try {
        const data = await adminService.getSettings()
        return res.status(200).json({ success: true, data, meta: { requestId: req.id } })
      } catch (err) {
        return next(err)
      }
    },

    async updateSettings(req, res, next) {
      try {
        const input = parseWithSchema(updateAdminSettingsSchema, req.body)
        const data = await adminService.updateSettings(req.auth.user.id, input)
        return res.status(200).json({ success: true, data, meta: { requestId: req.id } })
      } catch (err) {
        return next(err)
      }
    },

    async changePassword(req, res, next) {
      try {
        const input = parseWithSchema(changePasswordSchema, req.body)
        const data = await adminService.changePassword(req.auth.user.id, input)
        clearSessionCookie(res)
        return res.status(200).json({ success: true, data, meta: { requestId: req.id } })
      } catch (err) {
        return next(err)
      }
    },
  }
}
