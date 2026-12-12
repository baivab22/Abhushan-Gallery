// const express = require("express");
// const { productUpload, videoUpload } = require("../handlers/multerProduct.handler");

// const router = express.Router();

// const {
//   getAllProduct,
//   createProduct,
//   deleteProduct,
//   updateProduct,
//   getProductDetailsById,
//   productListByCategory,
//   deleteProductImages,
//   CreateProductImage,
//   deleteProductColorVariantImages,
//   getAllProductVariantImages,
// } = require("../controllers/product.controller");
// const productController = require("../controllers/product.controller");

// const cpUploadProductVideo = videoUpload.array("video", 12);
// const cpUploadProduct = productUpload.array("coloredImage", 12);

// router.route("/product").get(getAllProduct);
// router.route("/product/new").post(cpUploadProductVideo, createProduct);
// router.patch("/product/:productId", cpUploadProductVideo, updateProduct);
// router.delete("/product/:productId", deleteProduct);
// router.delete("/product/:productId/:imroageId", deleteProductImages);
// router.get("/product/:productId", getProductDetailsById);
// router.get("/product/category/:categoryId", productListByCategory);


// router.get('/products/hot-selling', productController.getHotSellingProducts);

// // Add product to hot selling
// // Protected route - only admin should be able to do this
// // If you have auth middleware, add it: router.post('/products/hot-selling', authenticate, isAdmin, productController.addToHotSelling);
// router.post('/products/hot-selling', productController.addToHotSelling);

// // Remove product from hot selling
// // Protected route - only admin should be able to do this
// // If you have auth middleware, add it: router.delete('/products/hot-selling/:productId', authenticate, isAdmin, productController.removeFromHotSelling);
// router.delete('/products/hot-selling/:productId', productController.removeFromHotSelling);

// // Bulk update hot selling status (optional)
// // Protected route - only admin should be able to do this
// router.patch('/products/hot-selling/bulk', productController.bulkUpdateHotSelling);

// router.route("/productImage/new").post(cpUploadProduct, CreateProductImage);

// router.delete(
//   "/productColor/:variantId/:imageId",
//   deleteProductColorVariantImages
// );

// router.route("/allColorVariant").get(getAllProductVariantImages);

// module.exports = router;

const express = require("express");
const multer = require("multer");
const path = require("path");
const fs = require("fs");
const { authenticate, requireAdmin } = require("../auth");

const router = express.Router();

// ✅ Setup storage directories
const uploadDirProducts = path.join(__dirname, "..", "uploads", "products");
if (!fs.existsSync(uploadDirProducts)) {
  fs.mkdirSync(uploadDirProducts, { recursive: true });
}

const uploadDirVideo = path.join(__dirname, "..", "uploads", "video");
if (!fs.existsSync(uploadDirVideo)) {
  fs.mkdirSync(uploadDirVideo, { recursive: true });
}

const isAllowedImage = (mimetype) =>
  /^image\/(png|jpe?g|gif|webp|jfif|pjpeg|x-png)$/i.test(mimetype || "");

const isAllowedVideo = (mimetype) =>
  /^video\/(mp4|webm|quicktime|x-msvideo)$/i.test(mimetype || "");

const resolveUploadDestination = (file) => {
  if (isAllowedVideo(file.mimetype)) {
    return uploadDirVideo;
  }

  if (isAllowedImage(file.mimetype)) {
    return uploadDirProducts;
  }

  return null;
};

// Route video uploads to uploads/video and images to uploads/products
const storageMixed = multer.diskStorage({
  destination: function (req, file, cb) {
    const destination = resolveUploadDestination(file);
    if (!destination) {
      return cb(
        new Error(`Unsupported upload type: ${file.mimetype || "unknown"}`)
      );
    }

    cb(null, destination);
  },
  filename: function (req, file, cb) {
    cb(null, Date.now() + "-" + file.originalname);
  },
});

// ✅ Create multer instances
const uploadProducts = multer({
  storage: storageMixed,
  fileFilter: (req, file, cb) => {
    if (isAllowedVideo(file.mimetype) || isAllowedImage(file.mimetype)) {
      return cb(null, true);
    }

    return cb(
      new Error(
        `Unsupported upload type for field ${file.fieldname}: ${file.mimetype || "unknown"}`
      ),
      false
    );
  },
});

const uploadVariant = multer({
  storage: storageMixed,
  fileFilter: (req, file, cb) => {
    if (!isAllowedImage(file.mimetype)) {
      return cb(
        new Error(`Image type not supported: ${file.mimetype || "unknown"}`),
        false
      );
    }
    return cb(null, true);
  },
});

// Product-detail generation only needs the bytes in memory: the image is sent
// to Gemini for analysis and never written to disk.
const uploadProductDetailsImage = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 10 * 1024 * 1024,
    files: 1,
  },
  fileFilter: (req, file, cb) => {
    if (isAllowedImage(file.mimetype)) return cb(null, true);
    return cb(
      new Error(`Image type not supported: ${file.mimetype || "unknown"}`)
    );
  },
}).single("image");

const singleProductDetailsImage = (req, res, next) => {
  uploadProductDetailsImage(req, res, (error) => {
    if (!error) return next();

    if (error.code === "LIMIT_FILE_SIZE") {
      return res.status(413).json({
        success: false,
        message: "Product images must be smaller than 10 MB.",
        code: "AI_DETAILS_IMAGE_TOO_LARGE",
      });
    }

    return res.status(400).json({
      success: false,
      message: error.message || "Only JPG, PNG, GIF, and WEBP images are supported.",
      code: "AI_DETAILS_INVALID_IMAGE",
    });
  });
};

// Variant image previews use the same in-memory upload handling as details
// generation: the source photo never needs to be persisted.
const uploadProductPreviewImage = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 10 * 1024 * 1024,
    files: 1,
  },
  fileFilter: (req, file, cb) => {
    if (isAllowedImage(file.mimetype)) return cb(null, true);
    return cb(
      new Error(`Image type not supported: ${file.mimetype || "unknown"}`)
    );
  },
}).single("image");

const singleProductPreviewImage = (req, res, next) => {
  uploadProductPreviewImage(req, res, (error) => {
    if (!error) return next();

    if (error.code === "LIMIT_FILE_SIZE") {
      return res.status(413).json({
        success: false,
        message: "Product images must be smaller than 10 MB.",
        code: "AI_IMAGE_TOO_LARGE",
      });
    }

    return res.status(400).json({
      success: false,
      message: error.message || "Only JPG, PNG, GIF, and WEBP images are supported.",
      code: "AI_IMAGE_INVALID_IMAGE",
    });
  });
};

// ✅ Configure field handlers for different endpoints
const cpUploadProductVideo = uploadProducts.any();

const cpUploadVariant = uploadVariant.any();

const { optimizeUploadedImages } = require("../handlers/imageProcessor");

const {
  getAllProduct,
  createProduct,
  deleteProduct,
  updateProduct,
  getProductDetailsById,
  productListByCategory,
  deleteProductImages,
  CreateProductImage,
  deleteProductColorVariantImages,
  getAllProductVariantImages,
  getHotSellingProducts,
  addToHotSelling,
  removeFromHotSelling,
  bulkUpdateHotSelling,
  bulkUpdateProductCategory,
  bulkUpdateProductSizes,
  generateProductDetails,
  generateProductImageVariant,
} = require("../controllers/product.controller");

// =====================================
// ROUTES
// =====================================

// Product CRUD
router.route("/product").get(getAllProduct);
router.route("/product/new").post(cpUploadProductVideo, optimizeUploadedImages, createProduct);
// Admin-only because each request calls a paid Gemini vision model.
router.post(
  "/product/generate-details",
  authenticate,
  requireAdmin,
  singleProductDetailsImage,
  generateProductDetails
);
// Admin-only: generates a preview image for one colour variant.
router.post(
  "/product/generate-image",
  authenticate,
  requireAdmin,
  singleProductPreviewImage,
  generateProductImageVariant
);
// Declared before "/product/:productId" on purpose: Express matches in
// declaration order, so a param route registered first would swallow the
// literal "bulk-category" segment and try to look up a product by that name.
router.patch("/product/bulk-category", bulkUpdateProductCategory);
// Same declaration-order reason as above: keep "bulk-size" out of the
// :productId route. This endpoint writes only the product `sizes` array.
router.patch("/product/bulk-size", bulkUpdateProductSizes);
router.patch("/product/:productId", cpUploadProductVideo, optimizeUploadedImages, updateProduct);
router.delete("/product/:productId", deleteProduct);
router.get("/product/:productId", getProductDetailsById);
router.get("/product/category/:categoryId", productListByCategory);
router.delete("/product/:productId/:imageId(*)", deleteProductImages);

// Hot Selling Routes
router.get('/products/hot-selling', getHotSellingProducts);
router.post('/products/hot-selling', addToHotSelling);
router.delete('/products/hot-selling/:productId', removeFromHotSelling);
router.patch('/products/hot-selling/bulk', bulkUpdateHotSelling);

// Product Image Variants
router.route("/productImage/new").post(cpUploadVariant, optimizeUploadedImages, CreateProductImage);
router.delete("/productColor/:variantId", deleteProductColorVariantImages);
router.route("/allColorVariant").get(getAllProductVariantImages);

module.exports = router;