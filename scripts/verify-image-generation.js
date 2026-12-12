/**
 * Live verification for Cloudflare Workers AI image generation.
 *
 * Sends a small generated reference image plus a prompt through the exact
 * service used by the "Generate AI Image" button, then validates the response.
 * This makes a real (billed) Workers AI call.
 *
 *   cd server
 *   npm run verify:image-generation
 *
 * Credentials are read from server/.env. They are never printed.
 */
require("dotenv").config({ path: require("path").join(__dirname, "..", ".env") });

const fs = require("fs");
const os = require("os");
const path = require("path");
const sharp = require("sharp");

const {
  generateProductImageStrict,
} = require("../services/cloudflareImage.service");

const makeReferenceImage = () => {
  const svg = `<svg width="900" height="600" xmlns="http://www.w3.org/2000/svg">
    <rect width="100%" height="100%" fill="#ffffff"/>
    <circle cx="450" cy="300" r="160" fill="none" stroke="#c9a227" stroke-width="34"/>
    <circle cx="450" cy="190" r="34" fill="#e9d98a"/>
  </svg>`;
  return sharp(Buffer.from(svg)).jpeg({ quality: 92 }).toBuffer();
};

const run = async () => {
  const accountId = String(process.env.CLOUDFLARE_ACCOUNT_ID || "").trim();
  const apiToken = String(process.env.CLOUDFLARE_API_TOKEN || "").trim();

  if (!accountId || !apiToken) {
    console.error(
      "Missing CLOUDFLARE_ACCOUNT_ID or CLOUDFLARE_API_TOKEN in server/.env."
    );
    process.exit(1);
  }

  console.log("Account ID length:", accountId.length);
  console.log("API token length:", apiToken.length);

  const reference = await makeReferenceImage();
  console.log("Reference image bytes:", reference.length);

  const startedAt = Date.now();
  const generated = await generateProductImageStrict(
    { buffer: reference, mimeType: "image/jpeg" },
    "Place this gold ring on a model hand in soft studio lighting, white background."
  );

  const meta = await sharp(generated.buffer).metadata();
  const outputPath = path.join(os.tmpdir(), "cf-image-generation-check.jpg");
  fs.writeFileSync(outputPath, generated.buffer);

  console.log("Generation succeeded in", Date.now() - startedAt, "ms");
  console.log("Output:", generated.mimeType, generated.ext);
  console.log("Dimensions:", `${meta.width}x${meta.height}`);
  console.log("Output bytes:", generated.buffer.length);
  console.log("Saved preview:", outputPath);
};

run().catch((error) => {
  console.error("Image generation failed:", error?.code || "UNKNOWN");
  console.error(error?.message || error);
  process.exit(1);
});
