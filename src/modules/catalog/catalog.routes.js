import { Router } from 'express'
import { createPrivateStorage } from '../../services/storage/private-storage.js'
import { createCatalogController } from './catalog.controller.js'
import { createCatalogService } from './catalog.service.js'

export function createCatalogRouter(pool, { storage = createPrivateStorage() } = {}) {
  const router = Router()
  const service = createCatalogService(pool, { storage })
  const controller = createCatalogController(service)

  router.get('/catalog/categories', controller.listCategories)
  router.get('/catalog/brands', controller.listBrands)
  router.get('/catalog/products', controller.listProducts)
  router.get('/catalog/products/:slug', controller.getProductBySlug)
  router.get('/catalog/products/:slug/images/:imageId/content', controller.getProductImageContent)
  router.get('/catalog/subsidies', controller.listSubsidies)

  return router
}
