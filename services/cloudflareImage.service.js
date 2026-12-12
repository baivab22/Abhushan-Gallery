/**
 * Cloudflare Workers AI image generation/editing helper (FLUX.2 Klein 4B).
 *
 * The admin's uploaded product image is sent as the reference image together
 * with the admin's prompt. Credentials are read from the server environment
 * only and never leave the backend.
 *
 * Cloudflare's FLUX.2 models use a multipart request:
 *   prompt, width, height, input_image_0 (file)
 * and return the generated image as base64 in `result.image`.
 */

const fs = require('fs')
const path = require('path')
const sharp = require('sharp')

const DEFAULT_MODEL = '@cf/black-forest-labs/flux-2-klein-4b'
const DEFAULT_TIMEOUT_MS = 90_000

// Cloudflare limits reference images to 512x512. `fit: inside` preserves the
// aspect ratio and `withoutEnlargement` avoids upscaling small uploads.
const REFERENCE_MAX_EDGE = 512

// FLUX.2 Klein supports larger output; 1024x1024 is a good product-image size
// and stays within Cloudflare's 1024px longest-edge limit.
const OUTPUT_WIDTH = 1024
const OUTPUT_HEIGHT = 1024

class ImageGenerationError extends Error {
  constructor(message, code = 'AI_IMAGE_ERROR', status = 502) {
    super(message)
    this.name = 'ImageGenerationError'
    this.code = code
    this.status = status
  }
}

const getConfig = () => {
  const accountId = String(process.env.CLOUDFLARE_ACCOUNT_ID || '').trim()
  const apiToken = String(process.env.CLOUDFLARE_API_TOKEN || '').trim()
  const model = String(
    process.env.CLOUDFLARE_IMAGE_MODEL || DEFAULT_MODEL
  ).trim()

  const configuredTimeoutMs = Number(
    process.env.CLOUDFLARE_IMAGE_TIMEOUT_MS || DEFAULT_TIMEOUT_MS
  )
  const timeoutMs =
    Number.isFinite(configuredTimeoutMs) && configuredTimeoutMs > 0
      ? configuredTimeoutMs
      : DEFAULT_TIMEOUT_MS

  return { accountId, apiToken, model, timeoutMs }
}

const detectImageFormat = (buffer) => {
  if (!Buffer.isBuffer(buffer) || buffer.length < 4) return null

  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return { mimeType: 'image/jpeg', ext: '.jpg' }
  }

  const pngSignature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  if (buffer.length >= 8 && buffer.subarray(0, 8).equals(pngSignature)) {
    return { mimeType: 'image/png', ext: '.png' }
  }

  if (
    buffer.length >= 12 &&
    buffer.toString('ascii', 0, 4) === 'RIFF' &&
    buffer.toString('ascii', 8, 12) === 'WEBP'
  ) {
    return { mimeType: 'image/webp', ext: '.webp' }
  }

  if (
    buffer.length >= 6 &&
    (buffer.toString('ascii', 0, 6) === 'GIF87a' ||
      buffer.toString('ascii', 0, 6) === 'GIF89a')
  ) {
    return { mimeType: 'image/gif', ext: '.gif' }
  }

  return null
}

const prepareReferenceImage = async (buffer) => {
  try {
    return await sharp(buffer, { failOn: 'none' })
      .rotate()
      .resize({
        width: REFERENCE_MAX_EDGE,
        height: REFERENCE_MAX_EDGE,
        fit: 'inside',
        withoutEnlargement: true,
      })
      .flatten({ background: '#ffffff' })
      .jpeg({ quality: 90, chromaSubsampling: '4:4:4' })
      .toBuffer()
  } catch (error) {
    console.error('[CloudflareImage] Could not prepare reference image:', error?.message || error)
    throw new ImageGenerationError(
      'The uploaded image could not be read. Please upload a valid JPG, PNG, GIF, or WEBP image.',
      'AI_IMAGE_INVALID_IMAGE',
      400
    )
  }
}

const fetchWithTimeout = async (url, options, timeoutMs) => {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)

  try {
    return await fetch(url, { ...options, signal: controller.signal })
  } catch (error) {
    if (error?.name === 'AbortError') {
      throw new ImageGenerationError(
        'Image generation took too long. Please try again.',
        'AI_IMAGE_TIMEOUT',
        504
      )
    }
    throw error
  } finally {
    clearTimeout(timer)
  }
}

const providerMessage = (payload, fallbackText = '') => {
  const first = payload?.errors?.[0]
  if (typeof first?.message === 'string' && first.message.trim()) {
    return first.message.trim()
  }

  const text = String(fallbackText || '')
    .replace(/\s+/g, ' ')
    .trim()

  // Avoid surfacing HTML error pages or huge upstream dumps to the admin.
  if (!text || text.startsWith('<')) return ''
  return text.slice(0, 200)
}

const mapHttpError = (status, payload, fallbackText) => {
  const detail = providerMessage(payload, fallbackText)

  if (status === 400 && /nsfw|content|safety|moderation/i.test(detail)) {
    return new ImageGenerationError(
      `Cloudflare blocked this image: ${detail}`,
      'AI_IMAGE_CONTENT_BLOCKED',
      422
    )
  }

  if (status === 401 || status === 403) {
    return new ImageGenerationError(
      'Cloudflare image generation is not configured correctly. Check CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN on the server.',
      'AI_IMAGE_NOT_CONFIGURED',
      503
    )
  }

  if (status === 429) {
    return new ImageGenerationError(
      'Image generation is rate-limited right now. Please wait a moment and try again.',
      'AI_IMAGE_RATE_LIMITED',
      429
    )
  }

  if (status >= 500) {
    return new ImageGenerationError(
      'Cloudflare could not generate the image right now. Please try again.',
      'AI_IMAGE_UPSTREAM_ERROR',
      502
    )
  }

  return new ImageGenerationError(
    detail
      ? `Image generation failed: ${detail}`
      : 'Could not generate the image right now. Please try again.',
    'AI_IMAGE_UPSTREAM_ERROR',
    502
  )
}

/**
 * Generate a new product image from an uploaded source image + prompt.
 * Throws a typed ImageGenerationError so the "Generate AI Image" button can
 * explain why no image was produced.
 *
 * @param {{buffer: Buffer, mimeType?: string}} input
 * @param {string} prompt
 * @returns {Promise<{buffer: Buffer, mimeType: string, ext: string}>}
 */
const generateProductImageStrict = async (input, prompt) => {
  const cleanPrompt = String(prompt || '').trim()
  if (!cleanPrompt) {
    throw new ImageGenerationError(
      'Please enter an image prompt first.',
      'AI_IMAGE_NO_PROMPT',
      400
    )
  }

  if (
    !input?.buffer ||
    !Buffer.isBuffer(input.buffer) ||
    input.buffer.length === 0
  ) {
    throw new ImageGenerationError(
      'Please upload a product image to use as the base.',
      'AI_IMAGE_NO_IMAGE',
      400
    )
  }

  const { accountId, apiToken, model, timeoutMs } = getConfig()
  if (!accountId || !apiToken) {
    throw new ImageGenerationError(
      'Image generation is not configured. Add CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN on the server.',
      'AI_IMAGE_NOT_CONFIGURED',
      503
    )
  }

  const referenceBuffer = await prepareReferenceImage(input.buffer)

  const form = new FormData()
  form.append('prompt', cleanPrompt)
  form.append('width', String(OUTPUT_WIDTH))
  form.append('height', String(OUTPUT_HEIGHT))
  form.append(
    'input_image_0',
    new Blob([referenceBuffer], { type: 'image/jpeg' }),
    'reference.jpg'
  )

  const endpoint = `https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/run/${model}`

  let response
  try {
    response = await fetchWithTimeout(
      endpoint,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${apiToken}` },
        body: form,
      },
      timeoutMs
    )
  } catch (error) {
    if (error instanceof ImageGenerationError) throw error
    console.error('[CloudflareImage] Request failed:', error?.message || error)
    throw new ImageGenerationError(
      'Could not reach Cloudflare image generation. Please try again.',
      'AI_IMAGE_UPSTREAM_ERROR',
      502
    )
  }

  const contentType = response.headers.get('content-type') || ''
  let rawBuffer = null
  let payload = null
  let errorText = ''

  if (contentType.startsWith('image/')) {
    rawBuffer = Buffer.from(await response.arrayBuffer())
  } else {
    const text = await response.text()
    try {
      payload = text ? JSON.parse(text) : null
    } catch {
      payload = null
    }

    if (response.ok) {
      const base64 = payload?.result?.image || payload?.image || ''
      if (typeof base64 === 'string' && base64.trim()) {
        rawBuffer = Buffer.from(base64, 'base64')
      }
    } else {
      errorText = text
    }
  }

  if (!response.ok) {
    console.error(
      '[CloudflareImage] Upstream error:',
      response.status,
      providerMessage(payload, errorText) || '(no provider message)'
    )
    throw mapHttpError(response.status, payload, errorText)
  }

  if (!rawBuffer || rawBuffer.length === 0) {
    throw new ImageGenerationError(
      'Cloudflare did not return an image. Try rephrasing the prompt.',
      'AI_IMAGE_EMPTY',
      502
    )
  }

  const format = detectImageFormat(rawBuffer)
  if (!format) {
    throw new ImageGenerationError(
      'Cloudflare returned an unreadable image. Please try again.',
      'AI_IMAGE_INVALID_RESPONSE',
      502
    )
  }

  return { buffer: rawBuffer, ...format }
}

/**
 * Non-strict variant used while saving. Any failure returns null so the caller
 * keeps the original uploaded image instead of failing the whole save.
 *
 * @param {{buffer: Buffer, mimeType?: string}} input
 * @param {string} prompt
 * @returns {Promise<{buffer: Buffer, mimeType: string, ext: string} | null>}
 */
const generateProductImage = async (input, prompt) => {
  try {
    return await generateProductImageStrict(input, prompt)
  } catch (error) {
    console.error(
      '[CloudflareImage] Generation failed; using original image:',
      error?.message || error
    )
    return null
  }
}

/**
 * If a prompt is provided, replace the uploaded file on disk with the
 * generated image. Returns the filename to store (unchanged on failure).
 *
 * @param {object} file - multer file (path, filename, mimetype, originalname)
 * @param {string} prompt
 * @param {string} uploadDir - absolute dir where file is stored
 * @returns {Promise<string>} filename to persist
 */
const maybeGenerateAndReplaceFile = async (file, prompt, uploadDir) => {
  const cleanPrompt = String(prompt || '').trim()
  if (!cleanPrompt || !file) return file?.filename

  const sourcePath = file.path || path.join(uploadDir, file.filename)
  let buffer
  try {
    buffer = fs.readFileSync(sourcePath)
  } catch (error) {
    console.error(
      '[CloudflareImage] Could not read uploaded file:',
      error?.message || error
    )
    return file.filename
  }

  const generated = await generateProductImage(
    {
      buffer,
      mimeType: file.mimetype || 'image/jpeg',
    },
    cleanPrompt
  )

  if (!generated?.buffer) return file.filename

  const base = path.basename(file.filename, path.extname(file.filename))
  const newFilename = `${base}-ai${generated.ext}`
  const newPath = path.join(uploadDir, newFilename)

  try {
    fs.writeFileSync(newPath, generated.buffer)
    try {
      if (fs.existsSync(sourcePath) && sourcePath !== newPath) {
        fs.unlinkSync(sourcePath)
      }
    } catch (cleanupError) {
      console.warn(
        '[CloudflareImage] Could not remove original upload:',
        cleanupError?.message || cleanupError
      )
    }
    return newFilename
  } catch (writeError) {
    console.error(
      '[CloudflareImage] Could not write generated image:',
      writeError?.message || writeError
    )
    return file.filename
  }
}

module.exports = {
  generateProductImage,
  generateProductImageStrict,
  maybeGenerateAndReplaceFile,
  ImageGenerationError,
}
