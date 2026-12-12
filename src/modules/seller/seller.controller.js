import { parseWithSchema } from '../auth/auth.validators.js'
import { clearSessionCookie } from '../auth/session.js'
import { changePasswordSchema, paginationQuerySchema, parsePositiveIntId } from '../buyer/buyer.validators.js'
import { optionalNoteSchema, rejectSuborderSchema, shipSuborderSchema } from '../orders/fulfilment.validators.js'
import {
  createSellerCategoryRequestSchema,
  createSellerProductSchema,
  kycDocumentUploadFieldsSchema,
  productImageUploadFieldsSchema,
  proposeProductSubsidySchema,
  sellerProductListQuerySchema,
  submitSellerVerificationSchema,
  updateProductImageSchema,
  updateProductStockSchema,
  updateSellerProductSchema,
  updateSellerProfileSchema,
  updateSellerVerificationBusinessSchema,
  upsertProductSpecSchema,
} from './seller.validators.js'

export function createSellerController(sellerService, sellerProductsService, sellerCategoriesService, fulfilmentService) {
  return {
    async dashboard(req, res, next) {
      try {
        const data = await sellerService.getDashboard(req.auth.user.id)
        return res.status(200).json({ success: true, data, meta: { requestId: req.id } })
      } catch (err) {
        return next(err)
      }
    },

    async getProfile(req, res, next) {
      try {
        const data = await sellerService.getProfile(req.auth.user.id)
        return res.status(200).json({ success: true, data, meta: { requestId: req.id } })
      } catch (err) {
        return next(err)
      }
    },

    async updateProfile(req, res, next) {
      try {
        const input = parseWithSchema(updateSellerProfileSchema, req.body)
        const data = await sellerService.updateProfile(req.auth.user.id, input)
        return res.status(200).json({ success: true, data, meta: { requestId: req.id } })
      } catch (err) {
        return next(err)
      }
    },

    async getVerification(req, res, next) {
      try {
        const data = await sellerService.getVerification(req.auth.user.id)
        return res.status(200).json({ success: true, data, meta: { requestId: req.id } })
      } catch (err) {
        return next(err)
      }
    },

    async updateVerificationBusiness(req, res, next) {
      try {
        const input = parseWithSchema(updateSellerVerificationBusinessSchema, req.body)
        const data = await sellerService.updateVerificationBusiness(req.auth.user.id, input)
        return res.status(200).json({ success: true, data, meta: { requestId: req.id } })
      } catch (err) {
        return next(err)
      }
    },

    async uploadDocument(req, res, next) {
      try {
        const fields = parseWithSchema(kycDocumentUploadFieldsSchema, req.body)
        const data = await sellerService.uploadDocument(req.auth.user.id, {
          docType: fields.docType,
          file: req.uploadedDocument,
        })
        return res.status(201).json({ success: true, data, meta: { requestId: req.id } })
      } catch (err) {
        return next(err)
      }
    },

    async replaceDocument(req, res, next) {
      try {
        const documentId = parsePositiveIntId(req.params.id, 'document')
        const fields = parseWithSchema(kycDocumentUploadFieldsSchema, req.body)
        const data = await sellerService.replaceDocument(req.auth.user.id, documentId, {
          docType: fields.docType,
          file: req.uploadedDocument,
        })
        return res.status(200).json({ success: true, data, meta: { requestId: req.id } })
      } catch (err) {
        return next(err)
      }
    },

    async deleteDocument(req, res, next) {
      try {
        const documentId = parsePositiveIntId(req.params.id, 'document')
        const data = await sellerService.deleteDocument(req.auth.user.id, documentId)
        return res.status(200).json({ success: true, data, meta: { requestId: req.id } })
      } catch (err) {
        return next(err)
      }
    },

    async getDocumentContent(req, res, next) {
      try {
        const documentId = parsePositiveIntId(req.params.id, 'document')
        const file = await sellerService.getDocumentContent(req.auth.user.id, documentId, {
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

    async submitVerification(req, res, next) {
      try {
        const input = parseWithSchema(submitSellerVerificationSchema, req.body)
        const data = await sellerService.submitVerification(req.auth.user.id, input)
        return res.status(200).json({ success: true, data, meta: { requestId: req.id } })
      } catch (err) {
        return next(err)
      }
    },

    async getCategories(req, res, next) {
      try {
        const data = await sellerCategoriesService.getSellerCategoriesOverview(req.auth)
        return res.status(200).json({ success: true, data, meta: { requestId: req.id } })
      } catch (err) {
        return next(err)
      }
    },

    async listCategoryRequests(req, res, next) {
      try {
        const data = await sellerCategoriesService.listRequestsForSeller(req.auth)
        return res.status(200).json({ success: true, data, meta: { requestId: req.id } })
      } catch (err) {
        return next(err)
      }
    },

    async createCategoryRequest(req, res, next) {
      try {
        const input = parseWithSchema(createSellerCategoryRequestSchema, req.body)
        const data = await sellerCategoriesService.createAdditionalRequest(req.auth, input)
        return res.status(201).json({ success: true, data, meta: { requestId: req.id } })
      } catch (err) {
        return next(err)
      }
    },

    async listProducts(req, res, next) {
      try {
        const query = parseWithSchema(sellerProductListQuerySchema, req.query)
        const data = await sellerProductsService.listProducts(req.auth, query)
        return res.status(200).json({ success: true, data, meta: { requestId: req.id } })
      } catch (err) {
        return next(err)
      }
    },

    async getCatalogOptions(req, res, next) {
      try {
        const data = await sellerProductsService.getCatalogOptions(req.auth)
        return res.status(200).json({ success: true, data, meta: { requestId: req.id } })
      } catch (err) {
        return next(err)
      }
    },

    async getProduct(req, res, next) {
      try {
        const productId = parsePositiveIntId(req.params.id, 'product')
        const data = await sellerProductsService.getProduct(req.auth, productId)
        return res.status(200).json({ success: true, data, meta: { requestId: req.id } })
      } catch (err) {
        return next(err)
      }
    },

    async createProduct(req, res, next) {
      try {
        const input = parseWithSchema(createSellerProductSchema, req.body)
        const data = await sellerProductsService.createProduct(req.auth, input, {})
        return res.status(201).json({ success: true, data, meta: { requestId: req.id } })
      } catch (err) {
        return next(err)
      }
    },

    async updateProduct(req, res, next) {
      try {
        const productId = parsePositiveIntId(req.params.id, 'product')
        const input = parseWithSchema(updateSellerProductSchema, req.body)
        const data = await sellerProductsService.updateProduct(req.auth, productId, input, {})
        return res.status(200).json({ success: true, data, meta: { requestId: req.id } })
      } catch (err) {
        return next(err)
      }
    },

    async updateProductStock(req, res, next) {
      try {
        const productId = parsePositiveIntId(req.params.id, 'product')
        const input = parseWithSchema(updateProductStockSchema, req.body)
        const data = await sellerProductsService.updateStock(req.auth, productId, input, {})
        return res.status(200).json({ success: true, data, meta: { requestId: req.id } })
      } catch (err) {
        return next(err)
      }
    },

    async upsertProductSpec(req, res, next) {
      try {
        const productId = parsePositiveIntId(req.params.id, 'product')
        const input = parseWithSchema(upsertProductSpecSchema, req.body)
        const data = await sellerProductsService.upsertSpecification(req.auth, productId, input, {})
        return res.status(200).json({ success: true, data, meta: { requestId: req.id } })
      } catch (err) {
        return next(err)
      }
    },

    async deleteProductSpec(req, res, next) {
      try {
        const productId = parsePositiveIntId(req.params.id, 'product')
        const specId = parsePositiveIntId(req.params.specId, 'specification')
        const data = await sellerProductsService.deleteSpecification(req.auth, productId, specId, {})
        return res.status(200).json({ success: true, data, meta: { requestId: req.id } })
      } catch (err) {
        return next(err)
      }
    },

    async uploadProductImage(req, res, next) {
      try {
        const productId = parsePositiveIntId(req.params.id, 'product')
        const fields = parseWithSchema(productImageUploadFieldsSchema, req.body)
        const data = await sellerProductsService.uploadImage(req.auth, productId, {
          file: req.uploadedDocument,
          fields,
        }, {})
        return res.status(201).json({ success: true, data, meta: { requestId: req.id } })
      } catch (err) {
        return next(err)
      }
    },

    async updateProductImage(req, res, next) {
      try {
        const productId = parsePositiveIntId(req.params.id, 'product')
        const imageId = parsePositiveIntId(req.params.imageId, 'image')
        const input = parseWithSchema(updateProductImageSchema, req.body)
        const data = await sellerProductsService.updateImage(req.auth, productId, imageId, input, {})
        return res.status(200).json({ success: true, data, meta: { requestId: req.id } })
      } catch (err) {
        return next(err)
      }
    },

    async deleteProductImage(req, res, next) {
      try {
        const productId = parsePositiveIntId(req.params.id, 'product')
        const imageId = parsePositiveIntId(req.params.imageId, 'image')
        const data = await sellerProductsService.deleteImage(req.auth, productId, imageId, {})
        return res.status(200).json({ success: true, data, meta: { requestId: req.id } })
      } catch (err) {
        return next(err)
      }
    },

    async getProductImageContent(req, res, next) {
      try {
        const productId = parsePositiveIntId(req.params.id, 'product')
        const imageId = parsePositiveIntId(req.params.imageId, 'image')
        const file = await sellerProductsService.getImageContent(req.auth, productId, imageId)
        res.setHeader('Cache-Control', 'private, no-store')
        res.setHeader('X-Content-Type-Options', 'nosniff')
        res.setHeader('Content-Type', file.mimeType)
        res.setHeader('Content-Disposition', `inline; filename="product-${productId}-${imageId}.${file.ext}"`)
        return res.status(200).send(file.buffer)
      } catch (err) {
        return next(err)
      }
    },

    async proposeProductSubsidy(req, res, next) {
      try {
        const productId = parsePositiveIntId(req.params.id, 'product')
        const input = parseWithSchema(proposeProductSubsidySchema, req.body)
        const data = await sellerProductsService.proposeSubsidy(req.auth, productId, input, {})
        return res.status(200).json({ success: true, data, meta: { requestId: req.id } })
      } catch (err) {
        return next(err)
      }
    },

    async removeProductSubsidy(req, res, next) {
      try {
        const productId = parsePositiveIntId(req.params.id, 'product')
        const schemeId = parsePositiveIntId(req.params.schemeId, 'subsidy')
        const data = await sellerProductsService.removeSubsidy(req.auth, productId, schemeId, {})
        return res.status(200).json({ success: true, data, meta: { requestId: req.id } })
      } catch (err) {
        return next(err)
      }
    },

    async submitProduct(req, res, next) {
      try {
        const productId = parsePositiveIntId(req.params.id, 'product')
        const data = await sellerProductsService.submitProduct(req.auth, productId, {})
        return res.status(200).json({ success: true, data, meta: { requestId: req.id } })
      } catch (err) {
        return next(err)
      }
    },

    async publishProduct(req, res, next) {
      try {
        const productId = parsePositiveIntId(req.params.id, 'product')
        const data = await sellerProductsService.publishProduct(req.auth, productId, {})
        return res.status(200).json({ success: true, data, meta: { requestId: req.id } })
      } catch (err) {
        return next(err)
      }
    },

    async unpublishProduct(req, res, next) {
      try {
        const productId = parsePositiveIntId(req.params.id, 'product')
        const data = await sellerProductsService.unpublishProduct(req.auth, productId, {})
        return res.status(200).json({ success: true, data, meta: { requestId: req.id } })
      } catch (err) {
        return next(err)
      }
    },

    async archiveProduct(req, res, next) {
      try {
        const productId = parsePositiveIntId(req.params.id, 'product')
        const data = await sellerProductsService.archiveProduct(req.auth, productId, {})
        return res.status(200).json({ success: true, data, meta: { requestId: req.id } })
      } catch (err) {
        return next(err)
      }
    },

    async listInventory(req, res, next) {
      try {
        const pagination = parseWithSchema(paginationQuerySchema, req.query)
        const data = await sellerService.listInventory(req.auth.user.id, pagination)
        return res.status(200).json({ success: true, data, meta: { requestId: req.id } })
      } catch (err) {
        return next(err)
      }
    },

    async listOrders(req, res, next) {
      try {
        const pagination = parseWithSchema(paginationQuerySchema, req.query)
        const data = await sellerService.listOrders(req.auth.user.id, pagination)
        return res.status(200).json({ success: true, data, meta: { requestId: req.id } })
      } catch (err) {
        return next(err)
      }
    },

    async getOrderDetail(req, res, next) {
      try {
        const orderId = parsePositiveIntId(req.params.id, 'seller order')
        const data = await sellerService.getOrderDetail(req.auth.user.id, orderId)
        return res.status(200).json({ success: true, data, meta: { requestId: req.id } })
      } catch (err) {
        return next(err)
      }
    },

    async acceptOrder(req, res, next) {
      try {
        const orderId = parsePositiveIntId(req.params.id, 'seller order')
        const input = parseWithSchema(optionalNoteSchema, req.body || {})
        const data = await fulfilmentService.acceptBySeller(null, req.auth.user.id, orderId, input, {
          ipAddress: req.ip || null,
          userAgent: req.get('user-agent') || null,
        })
        return res.status(200).json({ success: true, data, meta: { requestId: req.id } })
      } catch (err) {
        return next(err)
      }
    },

    async rejectOrder(req, res, next) {
      try {
        const orderId = parsePositiveIntId(req.params.id, 'seller order')
        const input = parseWithSchema(rejectSuborderSchema, req.body)
        const data = await fulfilmentService.rejectBySeller(null, req.auth.user.id, orderId, input, {
          ipAddress: req.ip || null,
          userAgent: req.get('user-agent') || null,
        })
        return res.status(200).json({ success: true, data, meta: { requestId: req.id } })
      } catch (err) {
        return next(err)
      }
    },

    async packOrder(req, res, next) {
      try {
        const orderId = parsePositiveIntId(req.params.id, 'seller order')
        const input = parseWithSchema(optionalNoteSchema, req.body || {})
        const data = await fulfilmentService.packBySeller(null, req.auth.user.id, orderId, input, {
          ipAddress: req.ip || null,
          userAgent: req.get('user-agent') || null,
        })
        return res.status(200).json({ success: true, data, meta: { requestId: req.id } })
      } catch (err) {
        return next(err)
      }
    },

    async shipOrder(req, res, next) {
      try {
        const orderId = parsePositiveIntId(req.params.id, 'seller order')
        const input = parseWithSchema(shipSuborderSchema, req.body)
        const data = await fulfilmentService.shipBySeller(null, req.auth.user.id, orderId, input, {
          ipAddress: req.ip || null,
          userAgent: req.get('user-agent') || null,
        })
        return res.status(200).json({ success: true, data, meta: { requestId: req.id } })
      } catch (err) {
        return next(err)
      }
    },

    async deliverOrder(req, res, next) {
      try {
        const orderId = parsePositiveIntId(req.params.id, 'seller order')
        const input = parseWithSchema(optionalNoteSchema, req.body || {})
        const data = await fulfilmentService.deliverBySeller(null, req.auth.user.id, orderId, input, {
          ipAddress: req.ip || null,
          userAgent: req.get('user-agent') || null,
        })
        return res.status(200).json({ success: true, data, meta: { requestId: req.id } })
      } catch (err) {
        return next(err)
      }
    },

    async getEarnings(req, res, next) {
      try {
        const data = await sellerService.getEarnings(req.auth.user.id)
        return res.status(200).json({ success: true, data, meta: { requestId: req.id } })
      } catch (err) {
        return next(err)
      }
    },

    async listNotifications(req, res, next) {
      try {
        const pagination = parseWithSchema(paginationQuerySchema, req.query)
        const data = await sellerService.listNotifications(req.auth.user.id, pagination)
        return res.status(200).json({ success: true, data, meta: { requestId: req.id } })
      } catch (err) {
        return next(err)
      }
    },

    async markNotificationRead(req, res, next) {
      try {
        const notificationId = parsePositiveIntId(req.params.id, 'notification')
        const data = await sellerService.markNotificationRead(req.auth.user.id, notificationId)
        return res.status(200).json({ success: true, data, meta: { requestId: req.id } })
      } catch (err) {
        return next(err)
      }
    },

    async changePassword(req, res, next) {
      try {
        const input = parseWithSchema(changePasswordSchema, req.body)
        const data = await sellerService.changePassword(req.auth.user.id, input)
        clearSessionCookie(res)
        return res.status(200).json({ success: true, data, meta: { requestId: req.id } })
      } catch (err) {
        return next(err)
      }
    },
  }
}
