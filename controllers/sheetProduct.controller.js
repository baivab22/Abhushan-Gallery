const { fetchSheetProducts } = require('../services/googleSheets.service');
const { Product } = require('../modals/product.modal');

// --- header mapping -------------------------------------------------------
// Normalize header names and map them to our product fields.
const HEADER_ALIASES = {
  name: ['product name', 'name', 'title', 'product title', 'item name'],
  sku: ['sku', 'product id', 'productid', 'product code', 'item code', 'id', 'code'],
  description: ['description', 'product description', 'details', 'product details', 'about'],
  category: ['category', 'product category'],
  subCategory: ['subcategory', 'sub category', 'sub-category', 'product subcategory'],
  nestedSubCategory: ['nested subcategory', 'nested sub category', 'nestedsubcategory', 'sub sub category', 'sub-sub-category'],
  brand: ['brand', 'brand name', 'manufacturer'],
  originalPrice: ['original price', 'regular price', 'mrp', 'price', 'originalprice', 'list price'],
  discountedPrice: ['discounted price', 'sale price', 'selling price', 'offer price', 'discount price'],
  discountPercentage: ['discount percentage', 'discount %', 'discount', 'discountpercent'],
  stockQuantity: ['stock quantity', 'stock', 'quantity', 'qty', 'inventory', 'available stock', 'total stock'],
  sizes: ['sizes', 'size', 'available sizes', 'variants size'],
  color: ['color', 'colour', 'variant color', 'variant colour', 'color name'],
  images: [
    'product image', 'image', 'images', 'image url', 'image urls', 'photo', 'photos', 'product images', 'image link',
    'generated image', 'generated image url', 'generated images', 'ai image', 'ai generated image'
  ],
  video: ['video', 'video url', 'product video'],
  tags: ['tags', 'tag'],
  isNewArrivals: ['new arrival', 'is new arrival', 'new arrivals', 'isnewarrivals'],
  isBestSelling: ['best selling', 'is best selling', 'bestseller', 'isbestselling'],
  isHotSelling: ['hot selling', 'is hot selling', 'ishotselling'],
  showInHomePage: ['show in home page', 'show on home page', 'homepage', 'showinhomepage'],
  isWatchAndShop: ['watch and shop', 'is watch and shop', 'iswatchandshop'],
  prompt: ['prompt', 'image prompt', 'ai prompt'],
  namePrompt: ['name prompt', 'nameprompt'],
  descriptionPrompt: ['description prompt', 'descriptionprompt'],
};

const aliasLookup = (() => {
  const map = new Map();
  for (const [field, aliases] of Object.entries(HEADER_ALIASES)) {
    for (const alias of aliases) {
      map.set(alias, field);
    }
  }
  return map;
})();

const normalizeHeader = (value) =>
  String(value || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9%]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

const detectFieldForHeader = (header) => {
  const normalized = normalizeHeader(header);
  if (!normalized) return null;

  if (aliasLookup.has(normalized)) return aliasLookup.get(normalized);

  // fuzzy contains checks (order matters)
  if (normalized.includes('sku') || normalized === 'id' || normalized.endsWith(' code')) return 'sku';
  if (normalized.includes('product name') || (normalized === 'name') || normalized.includes('title')) return 'name';
  if (normalized.includes('description') || normalized.includes('detail')) return 'description';
  if (normalized.includes('nested') && normalized.includes('sub')) return 'nestedSubCategory';
  if (normalized.includes('sub') && normalized.includes('category')) return 'subCategory';
  if (normalized === 'category' || normalized.includes('product category')) return 'category';
  if (normalized.includes('brand')) return 'brand';
  if (normalized.includes('discount') && normalized.includes('percent')) return 'discountPercentage';
  if (normalized.includes('selling') || normalized.includes('sale') || normalized.includes('offer')) return 'discountedPrice';
  if (normalized.includes('original') || normalized.includes('regular') || normalized === 'mrp' || normalized === 'price') return 'originalPrice';
  if (normalized.includes('stock') || normalized === 'qty' || normalized.includes('quantity') || normalized.includes('inventory')) return 'stockQuantity';
  if (normalized.includes('size')) return 'sizes';
  if (normalized.includes('color') || normalized.includes('colour')) return 'color';
  if (normalized.includes('image') || normalized.includes('photo')) return 'images';
  if (normalized.includes('video')) return 'video';
  return null;
};

const buildHeaderMap = (headers) => {
  const map = {};
  headers.forEach((header) => {
    const field = detectFieldForHeader(header);
    // Don't overwrite an already-mapped field (first match wins) except allow multiple image columns
    if (!field) return;
    if (field === 'images') {
      if (!map.images) map.images = [];
      map.images.push(header);
      return;
    }
    if (!map[field]) map[field] = header;
  });
  return map;
};

const pick = (row, header) => {
  if (!header) return '';
  if (Object.prototype.hasOwnProperty.call(row.raw, header)) return row.raw[header];
  // fallback to normalized
  const key = normalizeHeader(header);
  return row.normalized[key] ?? '';
};

const parseNumber = (value) => {
  if (value === undefined || value === null || value === '') return null;
  const cleaned = String(value).replace(/[^0-9.\-]/g, '');
  if (!cleaned || cleaned === '-' || cleaned === '.') return null;
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : null;
};

const parseBoolean = (value) => {
  const v = String(value ?? '').trim().toLowerCase();
  if (['true', 'yes', '1', 'y'].includes(v)) return true;
  if (['false', 'no', '0', 'n'].includes(v)) return false;
  return null;
};

const parseList = (value) => {
  if (value === undefined || value === null || value === '') return [];
  if (Array.isArray(value)) return value.map((v) => String(v).trim()).filter(Boolean);
  return String(value)
    .split(/[,|\n]+/)
    .map((v) => v.trim())
    .filter(Boolean);
};

const normalizeImageUrl = (value) => {
  const raw = String(value || '').trim();
  if (!raw) return '';
  // Convert Google Drive share links to a direct image URL.
  // Examples:
  //  https://drive.google.com/file/d/<id>/view?usp=...
  //  https://drive.google.com/open?id=<id>
  //  https://drive.google.com/uc?id=<id>&export=download
  const driveFileMatch = raw.match(/https?:\/\/drive\.google\.com\/file\/d\/([a-zA-Z0-9_-]+)/i);
  if (driveFileMatch && driveFileMatch[1]) {
    return `https://drive.google.com/uc?export=view&id=${driveFileMatch[1]}`;
  }
  const driveIdMatch = raw.match(/[?&]id=([a-zA-Z0-9_-]+)/i);
  if (driveIdMatch && driveIdMatch[1] && /drive\.google\.com/i.test(raw)) {
    return `https://drive.google.com/uc?export=view&id=${driveIdMatch[1]}`;
  }
  if (/^https?:\/\//i.test(raw)) return raw;
  return '';
};

const parseImageList = (row, headerMap) => {
  const headers = Array.isArray(headerMap.images) ? headerMap.images : [];
  const urls = [];
  for (const header of headers) {
    const raw = pick(row, header);
    for (const part of parseList(raw)) {
      // also split by whitespace if it looks like multiple URLs
      const maybeUrls = part.split(/\s+/).map((s) => s.trim()).filter(Boolean);
      for (const u of maybeUrls) {
        const normalized = normalizeImageUrl(u);
        if (normalized) urls.push(normalized);
      }
    }
  }
  // de-dupe
  return Array.from(new Set(urls));
};

const pickFirstImage = (row, headerMap) => parseImageList(row, headerMap)[0] || '';

const normalizeSku = (value) => String(value ?? '').trim();

const isMeaningful = (value) => String(value ?? '').trim() !== '';

const parseBooleanLoose = (value) => {
  const b = parseBoolean(value);
  if (b !== null) return b;
  const v = String(value ?? '').trim().toLowerCase();
  if (!v) return null;
  if (['active', 'enabled', 'on'].includes(v)) return true;
  if (['inactive', 'disabled', 'off'].includes(v)) return false;
  return null;
};

const extractColorVariants = (row) => {
  const normalizedEntries = Object.entries(row.normalized || {});
  const groups = new Map();

  const ensure = (idx) => {
    if (!groups.has(idx)) groups.set(idx, { index: idx, name: '', stockQuantity: null, images: [] });
    return groups.get(idx);
  };

  for (const [key, value] of normalizedEntries) {
    // Supports: color1_name, color 1 name, color1_stockQuantity, color1_stock_quantity, color1_images, etc.
    // `key` is already normalized (lowercase, non-alnum -> spaces) by normalizeRow.
    const m = key.match(/^color\s*(\d+)\s*(.*)$/i);
    if (!m) continue;
    const idx = Number(m[1]);
    if (!Number.isFinite(idx) || idx <= 0) continue;
    const rest = String(m[2] || '').trim().toLowerCase();
    // Skip unrelated columns that happen to start with "color" but not colorN_...
    // (e.g. "color" handled separately)
    if (rest === '') {
      const group = ensure(idx);
      const name = String(value ?? '').trim();
      if (name && !group.name) group.name = name;
      continue;
    }

    const group = ensure(idx);
    const isStock = /(stock|qty|quantity)/i.test(rest);
    const isImage = /(image|images|photo|photos|generated)/i.test(rest);
    const isName = rest === 'name' || rest === 'color' || rest === 'colour' || rest === 'color name' || rest === 'colour name' || (!isStock && !isImage && /\bname\b/.test(rest));

    if (isStock) {
      const n = parseNumber(value);
      if (n !== null) group.stockQuantity = Math.max(0, Math.floor(n));
    } else if (isImage) {
      for (const part of parseList(value)) {
        const maybe = String(part || '').trim();
        const normalized = normalizeImageUrl(maybe);
        if (normalized) {
          group.images.push(normalized);
        } else {
          // If a cell contains space-separated URLs, try splitting further.
          for (const bit of maybe.split(/\s+/).map((s) => s.trim()).filter(Boolean)) {
            const n2 = normalizeImageUrl(bit);
            if (n2) group.images.push(n2);
          }
        }
      }
    } else if (isName || rest === '') {
      const name = String(value ?? '').trim();
      if (name) group.name = name;
    } else {
      // Unknown suffix; if value looks like a name, treat as name.
      const name = String(value ?? '').trim();
      if (name && !group.name && !isStock && !isImage) group.name = name;
    }
  }

  const variants = Array.from(groups.values())
    .sort((a, b) => a.index - b.index)
    .map((g) => ({
      name: String(g.name || '').trim(),
      stockQuantity: g.stockQuantity,
      images: Array.from(new Set((g.images || []).filter(Boolean))),
    }))
    .filter((g) => g.name || g.stockQuantity !== null || g.images.length > 0);

  return variants;
};

const buildMappedProduct = (row, headerMap) => {
  const name = String(pick(row, headerMap.name) || '').trim();
  const sku = normalizeSku(pick(row, headerMap.sku));
  const description = String(pick(row, headerMap.description) || '').trim();
  const categoryName = String(pick(row, headerMap.category) || '').trim();
  const subCategoryName = String(pick(row, headerMap.subCategory) || '').trim();
  const nestedSubCategoryName = String(pick(row, headerMap.nestedSubCategory) || '').trim();
  const brand = String(pick(row, headerMap.brand) || '').trim();

  const originalPrice = parseNumber(pick(row, headerMap.originalPrice));
  const discountedPriceRaw = parseNumber(pick(row, headerMap.discountedPrice));
  const discountPercentageRaw = parseNumber(pick(row, headerMap.discountPercentage));
  const stockQuantityRaw = parseNumber(pick(row, headerMap.stockQuantity));

  let discountPercentage = discountPercentageRaw;
  let discountedPrice = discountedPriceRaw;
  if ((discountedPrice === null || discountedPrice === undefined) && originalPrice !== null && discountPercentage !== null && discountPercentage > 0) {
    discountedPrice = Math.round((originalPrice - (originalPrice * discountPercentage) / 100) * 100) / 100;
  }
  if ((discountPercentage === null || discountPercentage === undefined) && originalPrice !== null && discountedPrice !== null && originalPrice > 0) {
    discountPercentage = Math.round(((originalPrice - discountedPrice) / originalPrice) * 100 * 100) / 100;
  }

  const sizes = parseList(pick(row, headerMap.sizes));
  const color = String(pick(row, headerMap.color) || '').trim();
  const images = parseImageList(row, headerMap);
  const video = String(pick(row, headerMap.video) || '').trim();
  const prompt = String(pick(row, headerMap.prompt) || '').trim();
  const namePrompt = String(pick(row, headerMap.namePrompt) || '').trim();
  const descriptionPrompt = String(pick(row, headerMap.descriptionPrompt) || '').trim();

  const colorVariants = extractColorVariants(row);

  // If there is a single legacy color/image but no colorN columns, represent it as one variant for prefill.
  if (colorVariants.length === 0 && (color || images.length > 0 || stockQuantityRaw !== null)) {
    colorVariants.push({
      name: color || '',
      stockQuantity: stockQuantityRaw !== null ? Math.max(0, Math.floor(stockQuantityRaw)) : null,
      images: images,
    });
  }

  // Total stock: prefer explicit stockQuantity, else sum of variant stocks when present.
  const variantStockSum = colorVariants.reduce((sum, v) => sum + (Number.isFinite(Number(v.stockQuantity)) ? Number(v.stockQuantity) : 0), 0);
  const hasVariantStock = colorVariants.some((v) => v.stockQuantity !== null && v.stockQuantity !== undefined);
  const stockQuantity = stockQuantityRaw !== null
    ? Math.max(0, Math.floor(stockQuantityRaw))
    : (hasVariantStock ? Math.max(0, Math.floor(variantStockSum)) : null);

  const missingFields = [];
  if (!name) missingFields.push('name');
  if (originalPrice === null) missingFields.push('originalPrice');
  // category/subCategory are required by existing create flow; flag if missing
  if (!categoryName) missingFields.push('category');
  if (!subCategoryName) missingFields.push('subCategory');
  // stock can be 0 but must be present
  if (stockQuantity === null) missingFields.push('stockQuantity');

  return {
    rowNumber: row.rowNumber,
    sku,
    name,
    description,
    brand,
    categoryName,
    subCategoryName,
    nestedSubCategoryName,
    originalPrice,
    discountedPrice,
    discountPercentage,
    stockQuantity,
    sizes,
    color,
    images,
    colorVariants,
    prompt,
    namePrompt,
    descriptionPrompt,
    isNewArrivals: parseBooleanLoose(pick(row, headerMap.isNewArrivals)),
    isBestSelling: parseBooleanLoose(pick(row, headerMap.isBestSelling)),
    isHotSelling: parseBooleanLoose(pick(row, headerMap.isHotSelling)),
    showInHomePage: parseBooleanLoose(pick(row, headerMap.showInHomePage)),
    isWatchAndShop: parseBooleanLoose(pick(row, headerMap.isWatchAndShop)),
    video: /^https?:\/\//i.test(video) ? video : '',
    raw: row.raw,
    missingFields,
  };
};

const computeStatus = ({ mapped, existingProduct }) => {
  if (existingProduct) return 'already_exists';
  if (mapped.missingFields.length > 0) return 'missing_information';
  return 'ready';
};

exports.getSheetProducts = async (req, res) => {
  try {
    const range = typeof req.query.range === 'string' ? req.query.range : undefined;
    const { headers, rows, spreadsheetId, range: resolvedRange } = await fetchSheetProducts({ range });

    if (headers.length === 0) {
      return res.status(200).json({
        success: true,
        message: 'Spreadsheet is empty or no header row was found.',
        data: {
          spreadsheetId,
          range: resolvedRange,
          headers: [],
          products: [],
          summary: { total: 0, new: 0, alreadyExists: 0, missingInformation: 0, ready: 0 },
        },
      });
    }

    const headerMap = buildHeaderMap(headers);
    const mappedProducts = rows.map((row) => buildMappedProduct(row, headerMap));

    // Build duplicate detection lookups.
    const skus = Array.from(new Set(mappedProducts.map((p) => normalizeSku(p.sku)).filter(Boolean)));
    const names = Array.from(new Set(mappedProducts.map((p) => p.name).filter(Boolean)));

    // Query existing products by sku (if schema supports it / stored) and by exact name (case-insensitive)
    const orConditions = [];
    if (skus.length > 0) {
      // sku may not exist on older docs; that's fine
      orConditions.push({ sku: { $in: skus } });
    }
    if (names.length > 0) {
      // case-insensitive exact match on name
      orConditions.push({
        $or: names.map((n) => ({ name: { $regex: new RegExp(`^${escapeRegex(n)}$`, 'i') } })),
      });
    }

    let existingProducts = [];
    if (orConditions.length > 0) {
      existingProducts = await Product.find({ $or: orConditions })
        .select('_id name sku')
        .lean();
    }

    const existingBySku = new Map();
    const existingByName = new Map();
    for (const p of existingProducts) {
      const sku = normalizeSku(p.sku);
      if (sku) existingBySku.set(sku.toLowerCase(), p);
      const name = String(p.name || '').trim().toLowerCase();
      if (name && !existingByName.has(name)) existingByName.set(name, p);
    }

    const products = mappedProducts.map((mapped) => {
      const skuKey = normalizeSku(mapped.sku).toLowerCase();
      const nameKey = String(mapped.name || '').trim().toLowerCase();

      const existing = (skuKey && existingBySku.get(skuKey)) || (nameKey && existingByName.get(nameKey)) || null;
      const status = computeStatus({ mapped, existingProduct: existing });

      // A stable id for the frontend (row-based, not used as DB identity)
      const importKey = mapped.sku || `row-${mapped.rowNumber}`;

      return {
        importKey,
        rowNumber: mapped.rowNumber,
        status, // 'new' | 'already_exists' | 'missing_information' | 'ready_to_import'
        statusLabel:
          status === 'already_exists'
            ? 'Already Exists'
            : status === 'missing_information'
            ? 'Missing Information'
            : status === 'ready_to_import'
            ? 'Ready to Import'
            : 'New',
        existingProduct: existing
          ? { id: String(existing._id), name: existing.name, sku: existing.sku || '' }
          : null,
        missingFields: mapped.missingFields,
        mapped: {
          sku: mapped.sku,
          name: mapped.name,
          description: mapped.description,
          brand: mapped.brand,
          categoryName: mapped.categoryName,
          subCategoryName: mapped.subCategoryName,
          nestedSubCategoryName: mapped.nestedSubCategoryName,
          originalPrice: mapped.originalPrice,
          discountedPrice: mapped.discountedPrice,
          discountPercentage: mapped.discountPercentage,
          stockQuantity: mapped.stockQuantity,
          sizes: mapped.sizes,
          color: mapped.color,
          images: mapped.images,
          colorVariants: mapped.colorVariants || [],
          prompt: mapped.prompt || '',
          namePrompt: mapped.namePrompt || '',
          descriptionPrompt: mapped.descriptionPrompt || '',
          isNewArrivals: mapped.isNewArrivals,
          isBestSelling: mapped.isBestSelling,
          isHotSelling: mapped.isHotSelling,
          showInHomePage: mapped.showInHomePage,
          isWatchAndShop: mapped.isWatchAndShop,
          video: mapped.video,
        },
        raw: mapped.raw,
      };
    });

    const summary = products.reduce(
      (acc, p) => {
        acc.total += 1;
        if (p.status === 'already_exists') acc.alreadyExists += 1;
        else if (p.status === 'missing_information') acc.missingInformation += 1;
        else if (p.status === 'ready_to_import') acc.ready += 1;
        else acc.new += 1;
        return acc;
      },
      { total: 0, new: 0, alreadyExists: 0, missingInformation: 0, ready: 0 }
    );

    return res.status(200).json({
      success: true,
      message: 'Sheet products fetched successfully',
      data: {
        spreadsheetId,
        range: resolvedRange,
        headers,
        headerMap,
        products,
        summary,
        fetchedAt: new Date().toISOString(),
      },
    });
  } catch (error) {
    console.error('[SheetProducts] Failed to fetch sheet products:', error);
    return res.status(500).json({
      success: false,
      message: error?.message || 'Failed to fetch products from Google Sheets',
    });
  }
};

// Lookup by SKU or name (used by frontend before create to prevent duplicates)
exports.checkSheetProductExists = async (req, res) => {
  try {
    const sku = normalizeSku(req.query.sku);
    const name = String(req.query.name || '').trim();

    if (!sku && !name) {
      return res.status(400).json({ success: false, message: 'Provide sku or name to check.' });
    }

    const or = [];
    if (sku) or.push({ sku });
    if (name) or.push({ name: { $regex: new RegExp(`^${escapeRegex(name)}$`, 'i') } });

    const existing = await Product.findOne({ $or: or }).select('_id name sku').lean();
    return res.status(200).json({
      success: true,
      exists: Boolean(existing),
      product: existing ? { id: String(existing._id), name: existing.name, sku: existing.sku || '' } : null,
    });
  } catch (error) {
    console.error('[SheetProducts] Exists check failed:', error);
    return res.status(500).json({ success: false, message: 'Failed to check existing product' });
  }
};

function escapeRegex(str) {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// Server-side proxy to fetch remote images for sheet import (avoids browser CORS issues with Google Drive, etc.).
exports.proxySheetImage = async (req, res) => {
  try {
    const rawUrl = String(req.query.url || '').trim();
    if (!rawUrl) return res.status(400).json({ success: false, message: 'url is required' });

    let parsed;
    try {
      parsed = new URL(rawUrl);
    } catch {
      return res.status(400).json({ success: false, message: 'Invalid URL' });
    }

    if (!['http:', 'https:'].includes(parsed.protocol)) {
      return res.status(400).json({ success: false, message: 'Only http/https URLs are allowed' });
    }

    // Basic SSRF guard: block localhost/private hosts by name
    const host = (parsed.hostname || '').toLowerCase();
    if (['localhost', '127.0.0.1', '0.0.0.0', '::1'].includes(host)) {
      return res.status(400).json({ success: false, message: 'Host not allowed' });
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 15000);
    let response;
    try {
      response = await fetch(parsed.toString(), {
        method: 'GET',
        redirect: 'follow',
        signal: controller.signal,
        headers: {
          'User-Agent': 'Mozilla/5.0 (SheetImportImageProxy)',
          'Accept': 'image/*,*/*;q=0.8',
        },
      });
    } finally {
      clearTimeout(timeout);
    }

    if (!response.ok) {
      return res.status(502).json({ success: false, message: `Failed to fetch image (HTTP ${response.status})` });
    }

    const contentType = String(response.headers.get('content-type') || '').toLowerCase();
    if (contentType && !contentType.startsWith('image/') && !contentType.includes('application/octet-stream')) {
      // Google Drive sometimes returns HTML (permission page). Surface a clear error.
      return res.status(415).json({ success: false, message: `URL did not return an image (content-type: ${contentType || 'unknown'}). If using Google Drive, make the file publicly accessible.` });
    }

    const arrayBuffer = await response.arrayBuffer();
    const buffer = Buffer.from(arrayBuffer);
    const maxBytes = 15 * 1024 * 1024; // 15MB
    if (buffer.length > maxBytes) {
      return res.status(413).json({ success: false, message: 'Image is too large to import (max 15MB).' });
    }
    if (buffer.length === 0) {
      return res.status(502).json({ success: false, message: 'Fetched image was empty.' });
    }

    res.setHeader('Content-Type', contentType || 'application/octet-stream');
    res.setHeader('Cache-Control', 'private, max-age=300');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    return res.status(200).send(buffer);
  } catch (error) {
    const isAbort = error?.name === 'AbortError';
    console.error('[SheetProducts] Image proxy failed:', error);
    return res.status(isAbort ? 504 : 500).json({
      success: false,
      message: isAbort ? 'Timed out while fetching image URL' : (error?.message || 'Failed to fetch image URL'),
    });
  }
};
