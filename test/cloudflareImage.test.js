const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const sharp = require('sharp')

const {
  generateProductImageStrict,
  generateProductImage,
  maybeGenerateAndReplaceFile,
  ImageGenerationError,
} = require('../services/cloudflareImage.service')

const makeJpeg = (width, height) =>
  sharp({
    create: {width, height, channels: 3, background: {r: 200, g: 170, b: 90}},
  })
    .jpeg()
    .toBuffer()

const jsonResponse = (body, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: {'content-type': 'application/json'},
  })

// Replace global.fetch for one test and restore the original afterwards.
const mockFetch = (t, impl) => {
  const original = global.fetch
  global.fetch = impl
  t.after(() => {
    global.fetch = original
  })
}

const withEnv = (t, values) => {
  const previous = {}
  for (const [key, value] of Object.entries(values)) {
    previous[key] = process.env[key]
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  })
}

const setValidConfig = (t, overrides = {}) =>
  withEnv(t, {
    CLOUDFLARE_ACCOUNT_ID: 'test-account',
    CLOUDFLARE_API_TOKEN: 'test-token',
    CLOUDFLARE_IMAGE_TIMEOUT_MS: '5000',
    ...overrides,
  })

test('sends the documented multipart contract and normalizes a base64 response', async (t) => {
  setValidConfig(t)
  const source = await makeJpeg(1600, 800)
  const generated = await makeJpeg(64, 64)

  let seen = null
  mockFetch(t, async (url, options) => {
    seen = {url, options}
    return jsonResponse({
      success: true,
      result: {image: generated.toString('base64')},
    })
  })

  const result = await generateProductImageStrict(
    {buffer: source, mimeType: 'image/jpeg'},
    'Place this ring on a model.'
  )

  assert.ok(seen, 'fetch was called')
  assert.equal(
    seen.url,
    'https://api.cloudflare.com/client/v4/accounts/test-account/ai/run/@cf/black-forest-labs/flux-2-klein-4b'
  )
  assert.equal(seen.options.headers.Authorization, 'Bearer test-token')
  assert.ok(seen.options.body instanceof FormData, 'body is multipart FormData')

  const form = seen.options.body
  assert.equal(form.get('prompt'), 'Place this ring on a model.')
  assert.equal(form.get('width'), '1024')
  assert.equal(form.get('height'), '1024')

  const part = form.get('input_image_0')
  assert.ok(part, 'reference image part exists')
  assert.equal(part.type, 'image/jpeg')
  assert.equal(part.name, 'reference.jpg')

  // 1600x800 is resized to fit 512x512 without distoring aspect ratio.
  const meta = await sharp(Buffer.from(await part.arrayBuffer())).metadata()
  assert.equal(meta.width, 512)
  assert.equal(meta.height, 256)
  assert.equal(meta.format, 'jpeg')

  assert.ok(result.buffer.equals(generated))
  assert.equal(result.mimeType, 'image/jpeg')
  assert.equal(result.ext, '.jpg')
})

test('accepts a raw image response as well as JSON', async (t) => {
  setValidConfig(t)
  const source = await makeJpeg(300, 300)
  const generated = await makeJpeg(40, 40)

  mockFetch(
    t,
    async () =>
      new Response(generated, {
        status: 200,
        headers: {'content-type': 'image/jpeg'},
      })
  )

  const result = await generateProductImageStrict({buffer: source}, 'x')
  assert.ok(result.buffer.equals(generated))
  assert.equal(result.mimeType, 'image/jpeg')
})

test('rejects a missing prompt or missing image before calling Cloudflare', async (t) => {
  setValidConfig(t)
  mockFetch(t, async () => {
    throw new Error('fetch should not be called')
  })

  await assert.rejects(
    () => generateProductImageStrict({buffer: Buffer.from('x')}, '   '),
    (error) =>
      error instanceof ImageGenerationError &&
      error.code === 'AI_IMAGE_NO_PROMPT' &&
      error.status === 400
  )

  await assert.rejects(
    () => generateProductImageStrict({buffer: Buffer.alloc(0)}, 'paint it'),
    (error) => error.code === 'AI_IMAGE_NO_IMAGE' && error.status === 400
  )
})

test('reports missing credentials as a configuration error', async (t) => {
  withEnv(t, {
    CLOUDFLARE_ACCOUNT_ID: undefined,
    CLOUDFLARE_API_TOKEN: undefined,
  })
  mockFetch(t, async () => {
    throw new Error('fetch should not be called')
  })

  await assert.rejects(
    () =>
      generateProductImageStrict(
        {buffer: Buffer.from('x')},
        'paint it'
      ),
    (error) =>
      error.code === 'AI_IMAGE_NOT_CONFIGURED' && error.status === 503
  )
})

test('maps rate limits, auth failures, and server errors to typed errors', async (t) => {
  setValidConfig(t)
  const source = await makeJpeg(120, 120)

  const cases = [
    [429, 'rate limited', 'AI_IMAGE_RATE_LIMITED', 429],
    [401, 'no auth', 'AI_IMAGE_NOT_CONFIGURED', 503],
    [500, 'boom', 'AI_IMAGE_UPSTREAM_ERROR', 502],
    [400, 'NSFW content detected', 'AI_IMAGE_CONTENT_BLOCKED', 422],
  ]

  for (const [status, message, code, expectedStatus] of cases) {
    mockFetch(t, async () =>
      jsonResponse({success: false, errors: [{message}]}, status)
    )
    await assert.rejects(
      () => generateProductImageStrict({buffer: source}, 'paint it'),
      (error) =>
        error instanceof ImageGenerationError &&
        error.code === code &&
        error.status === expectedStatus
    )
  }
})

test('surfaces an unreadable provider payload instead of saving broken bytes', async (t) => {
  setValidConfig(t)
  const source = await makeJpeg(120, 120)

  mockFetch(t, async () =>
    jsonResponse({
      success: true,
      result: {image: Buffer.from('not-an-image').toString('base64')},
    })
  )

  await assert.rejects(
    () => generateProductImageStrict({buffer: source}, 'paint it'),
    (error) => error.code === 'AI_IMAGE_INVALID_RESPONSE' && error.status === 502
  )
})

test('uses a readable message for non-JSON upstream errors', async (t) => {
  setValidConfig(t)
  const source = await makeJpeg(120, 120)

  mockFetch(
    t,
    async () =>
      new Response('upstream exploded', {
        status: 400,
        headers: {'content-type': 'text/plain'},
      })
  )

  await assert.rejects(
    () => generateProductImageStrict({buffer: source}, 'paint it'),
    (error) =>
      error.code === 'AI_IMAGE_UPSTREAM_ERROR' &&
      /upstream exploded/.test(error.message)
  )
})

test('hides raw upstream detail behind a generic 5xx message', async (t) => {
  setValidConfig(t)
  const source = await makeJpeg(120, 120)

  mockFetch(
    t,
    async () =>
      new Response('<html>internal stack trace</html>', {
        status: 502,
        headers: {'content-type': 'text/html'},
      })
  )

  await assert.rejects(
    () => generateProductImageStrict({buffer: source}, 'paint it'),
    (error) =>
      error.code === 'AI_IMAGE_UPSTREAM_ERROR' &&
      !/stack trace|<html>/.test(error.message)
  )
})

test('times out slow requests with a clear error', async (t) => {
  setValidConfig(t, {CLOUDFLARE_IMAGE_TIMEOUT_MS: '25'})
  const source = await makeJpeg(120, 120)

  mockFetch(
    t,
    (url, options) =>
      new Promise((resolve, reject) => {
        const abortError = Object.assign(new Error('aborted'), {
          name: 'AbortError',
        })
        if (options.signal?.aborted) return reject(abortError)
        options.signal?.addEventListener('abort', () => reject(abortError))
      })
  )

  await assert.rejects(
    () => generateProductImageStrict({buffer: source}, 'paint it'),
    (error) => error.code === 'AI_IMAGE_TIMEOUT' && error.status === 504
  )
})

test('non-strict generation returns null instead of throwing', async (t) => {
  setValidConfig(t)
  mockFetch(t, async () => {
    throw new Error('network down')
  })

  const result = await generateProductImage(
    {buffer: Buffer.from('not-an-image')},
    'paint it'
  )
  assert.equal(result, null)
})

test('save helper writes the generated file and removes the original', async (t) => {
  setValidConfig(t)
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-save-'))
  t.after(() => fs.rmSync(dir, {recursive: true, force: true}))

  const generated = await makeJpeg(48, 48)
  mockFetch(t, async () =>
    jsonResponse({
      success: true,
      result: {image: generated.toString('base64')},
    })
  )

  const originalPath = path.join(dir, 'upload-1.jpg')
  fs.writeFileSync(originalPath, await makeJpeg(200, 200))
  const file = {
    filename: 'upload-1.jpg',
    path: originalPath,
    mimetype: 'image/jpeg',
  }

  const filename = await maybeGenerateAndReplaceFile(
    file,
    'Use a white studio background.',
    dir
  )

  assert.equal(filename, 'upload-1-ai.jpg')
  assert.equal(fs.existsSync(originalPath), false, 'original was removed')
  assert.equal(fs.existsSync(path.join(dir, filename)), true)
  const meta = await sharp(path.join(dir, filename)).metadata()
  assert.equal(meta.width, 48)
  assert.equal(meta.height, 48)
})

test('save helper leaves the original untouched when no prompt is given', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-save-'))
  t.after(() => fs.rmSync(dir, {recursive: true, force: true}))

  mockFetch(t, async () => {
    throw new Error('fetch should not be called')
  })

  const originalPath = path.join(dir, 'upload-2.jpg')
  fs.writeFileSync(originalPath, await makeJpeg(80, 80))
  const file = {
    filename: 'upload-2.jpg',
    path: originalPath,
    mimetype: 'image/jpeg',
  }

  const filename = await maybeGenerateAndReplaceFile(file, '', dir)
  assert.equal(filename, 'upload-2.jpg')
  assert.equal(fs.existsSync(originalPath), true)
})
