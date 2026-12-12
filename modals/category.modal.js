const mongoose = require("mongoose");

// Schema for nested subcategories (leaf level)
const subCategoryNestedSchema = new mongoose.Schema({
  name: {
    type: String,
    unique: true,
    index: true,
  },
  discountPercentage: {
    type: Number,
    default: 0,
    min: 0,
    max: 100,
  },
  // Prompts are inherited by products created under this category. Three
  // separate prompts let the AI generate a name, a description and a product
  // image with different instructions.
  namePrompt: {
    type: String,
    default: "",
  },
  descriptionPrompt: {
    type: String,
    default: "",
  },
  imagePrompt: {
    type: String,
    default: "",
  },
  // Legacy single prompt. Still read as a fallback for imagePrompt so that
  // categories saved before the split keep working.
  defaultPrompt: {
    type: String,
    default: "",
  },
});

// Schema for subcategories (can have nested subcategories)
const subCategorySchema = new mongoose.Schema({
  name: {
    type: String,
    unique: true,
    index: true,
  },
  discountPercentage: {
    type: Number,
    default: 0,
    min: 0,
    max: 100,
  },
  // Prompts are inherited by products created under this category. Three
  // separate prompts let the AI generate a name, a description and a product
  // image with different instructions.
  namePrompt: {
    type: String,
    default: "",
  },
  descriptionPrompt: {
    type: String,
    default: "",
  },
  imagePrompt: {
    type: String,
    default: "",
  },
  // Legacy single prompt. Still read as a fallback for imagePrompt so that
  // categories saved before the split keep working.
  defaultPrompt: {
    type: String,
    default: "",
  },
  subCategories: [
    {
      type: mongoose.Schema.Types.ObjectId,
      ref: "SubCategoryNested",
    },
  ],
});

// Schema for top-level categories
const categorySchema = new mongoose.Schema({
  name: {
    type: String,
    unique: true,
    index: true,
  },
  image: {
    type: String, // You can store image URL or path here
    default: null,
  },
  discountPercentage: {
    type: Number,
    default: 0,
    min: 0,
    max: 100,
  },
  // Prompts are inherited by products created under this category. Three
  // separate prompts let the AI generate a name, a description and a product
  // image with different instructions.
  namePrompt: {
    type: String,
    default: "",
  },
  descriptionPrompt: {
    type: String,
    default: "",
  },
  imagePrompt: {
    type: String,
    default: "",
  },
  // Legacy single prompt. Still read as a fallback for imagePrompt so that
  // categories saved before the split keep working.
  defaultPrompt: {
    type: String,
    default: "",
  },
  subCategories: [
    {
      type: mongoose.Schema.Types.ObjectId,
      ref: "SubCategory",
    },
  ],
});

// Add transformation to remove _id and replace with id
const transformId = (doc, ret) => {
  ret.id = ret._id;
  delete ret._id;
  delete ret.__v;
};

categorySchema.set("toJSON", { transform: transformId });
subCategorySchema.set("toJSON", { transform: transformId });
subCategoryNestedSchema.set("toJSON", { transform: transformId });

// Export models
exports.Category = mongoose.model("Category", categorySchema);
exports.SubCategory = mongoose.model("SubCategory", subCategorySchema);
exports.SubCategoryNested = mongoose.model(
  "SubCategoryNested",
  subCategoryNestedSchema
);
