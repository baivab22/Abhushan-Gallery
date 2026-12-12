const express = require('express');
const { authenticate, requireAdmin } = require('../auth');
const {
  getSheetProducts,
  checkSheetProductExists,
  proxySheetImage,
} = require('../controllers/sheetProduct.controller');

const router = express.Router();

// Admin-only: reads product rows from configured Google Sheet
router.get('/products/sheets', authenticate, requireAdmin, getSheetProducts);

// Admin-only: quick duplicate check (sku/name)
router.get('/products/sheets/exists', authenticate, requireAdmin, checkSheetProductExists);

// Admin-only: proxy remote image URLs for prefill (avoids browser CORS on Drive links)
router.get('/products/sheets/image-proxy', authenticate, requireAdmin, proxySheetImage);

module.exports = router;
