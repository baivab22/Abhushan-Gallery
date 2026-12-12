const fs = require('fs');
const path = require('path');
const { google } = require('googleapis');

const SPREADSHEET_ID_DEFAULT = '1atWO3oJqh7RqZsXM4LUH-JjClrwcI-D0kK-t1SxnMSk';

const toHeaderKey = (value) =>
  String(value || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

const DEFAULT_CREDENTIAL_PATHS = [
  // Recommended: place the downloaded service-account JSON here (gitignored)
  path.join(__dirname, '..', 'config', 'google-sheets-service-account.json'),
  path.join(__dirname, '..', 'config', 'google-service-account.json'),
  path.join(__dirname, '..', 'google-sheets-service-account.json'),
  // Common name when downloaded from Google Cloud
  path.join(__dirname, '..', 'service-account.json'),
];

const resolveCredentialFilePath = () => {
  const explicit =
    process.env.GOOGLE_SHEETS_CREDENTIALS_FILE ||
    process.env.GOOGLE_APPLICATION_CREDENTIALS;

  if (explicit && String(explicit).trim()) {
    const rawPath = String(explicit).trim();
    if (path.isAbsolute(rawPath)) {
      return { resolved: rawPath, explicit: true };
    }
    // Try common bases so relative paths work regardless of where the server is started from.
    const candidates = [
      path.resolve(process.cwd(), rawPath),
      path.resolve(__dirname, '..', rawPath),
      path.resolve(__dirname, rawPath),
    ];
    const resolved = candidates.find((candidate) => fs.existsSync(candidate)) || candidates[0];
    return { resolved, explicit: true, tried: candidates };
  }

  for (const candidate of DEFAULT_CREDENTIAL_PATHS) {
    if (fs.existsSync(candidate)) {
      return { resolved: candidate, explicit: false };
    }
  }

  return { resolved: null, explicit: false };
};

const getCredentials = () => {
  // Preferred for deployments: JSON string in env
  const jsonEnv = process.env.GOOGLE_SHEETS_CREDENTIALS_JSON;
  if (jsonEnv && String(jsonEnv).trim()) {
    try {
      return JSON.parse(jsonEnv);
    } catch (err) {
      throw new Error('GOOGLE_SHEETS_CREDENTIALS_JSON is not valid JSON.');
    }
  }

  // File path (explicit env, or auto-detected default location)
  const resolvedInfo = resolveCredentialFilePath();
  const { resolved, explicit, tried } = resolvedInfo;

  if (resolved) {
    if (!fs.existsSync(resolved)) {
      const triedMsg = explicit && Array.isArray(tried) && tried.length
        ? ` Checked: ${tried.join(', ')}.`
        : '';
      throw new Error(
        `Google Sheets credentials file not found at: ${resolved}.${triedMsg} Set GOOGLE_SHEETS_CREDENTIALS_FILE to a valid service-account JSON path.`
      );
    }

    const raw = fs.readFileSync(resolved, 'utf8');
    try {
      const parsed = JSON.parse(raw);
      if (!parsed.client_email || !parsed.private_key) {
        throw new Error('missing client_email/private_key');
      }
      return parsed;
    } catch (err) {
      throw new Error(
        `Google Sheets credentials file is invalid (${resolved}). Make sure it is the downloaded Google service-account JSON key (contains client_email and private_key).`
      );
    }
  }

  const expected = path.join(__dirname, '..', 'config', 'google-sheets-service-account.json');
  throw new Error(
    `Google Sheets credentials are not configured. ` +
      `Fix (pick one): ` +
      `1) Save your downloaded Google service-account JSON as "${expected}" (recommended for local dev), OR ` +
      `2) set GOOGLE_SHEETS_CREDENTIALS_FILE=/absolute/path/to/service-account.json in server/.env, OR ` +
      `3) set GOOGLE_SHEETS_CREDENTIALS_JSON='{...}' in server/.env. ` +
      `Then share the spreadsheet with the service account client_email and restart the server.`
  );
};

let cachedSheetsClient = null;
let cachedClientKey = null;

const getSheetsClient = () => {
  const credentials = getCredentials();
  const key = credentials.client_email || credentials.project_id || 'google-sheets';

  if (cachedSheetsClient && cachedClientKey === key) {
    return cachedSheetsClient;
  }

  const auth = new google.auth.GoogleAuth({
    credentials,
    scopes: ['https://www.googleapis.com/auth/spreadsheets.readonly'],
  });

  cachedSheetsClient = google.sheets({ version: 'v4', auth });
  cachedClientKey = key;
  return cachedSheetsClient;
};

const isNonEmptyCell = (value) => String(value ?? '').trim() !== '';

const HEADER_HINTS = new Set([
  'name', 'product name', 'title', 'sku', 'price', 'original price', 'discounted price',
  'discount percentage', 'discount', 'category', 'sub category', 'subcategory', 'description',
  'stock', 'stock quantity', 'quantity', 'image', 'images', 'product image', 'brand', 'color', 'size', 'sizes',
]);

const scoreHeaderRow = (row) => {
  const cells = Array.isArray(row) ? row : [];
  const nonEmpty = cells.map((c) => String(c ?? '').trim()).filter(Boolean);
  if (nonEmpty.length === 0) return -1;

  let score = 0;
  for (const cell of nonEmpty) {
    const normalized = toHeaderKey(cell);
    if (!normalized) continue;
    if (HEADER_HINTS.has(normalized)) score += 5;
    else if ([...HEADER_HINTS].some((hint) => normalized === hint || normalized.includes(hint) || hint.includes(normalized))) score += 2;
    else score += 1; // any non-empty cell can be a header
  }
  // Prefer rows with several non-empty cells (real header rows)
  if (nonEmpty.length >= 2) score += 2;
  return score;
};

const detectHeaderRowIndex = (values) => {
  let bestIndex = -1;
  let bestScore = -1;
  const maxScan = Math.min(values.length, 10); // headers should be near the top
  for (let i = 0; i < maxScan; i++) {
    const score = scoreHeaderRow(values[i]);
    if (score > bestScore) {
      bestScore = score;
      bestIndex = i;
    }
  }
  // Require at least some signal (avoid picking a random empty-ish row)
  if (bestIndex === -1 || bestScore < 3) return -1;
  return bestIndex;
};

const normalizeRow = (headers, rowValues, rowIndex, headerRowIndex) => {
  const raw = {};
  const normalized = {};

  headers.forEach((header, index) => {
    const value = rowValues[index] ?? '';
    const cleanValue = typeof value === 'string' ? value.trim() : value;
    raw[header] = cleanValue;

    const key = toHeaderKey(header);
    if (key) {
      normalized[key] = cleanValue;
    }
  });

  // Ignore completely empty rows
  const hasAnyValue = Object.values(normalized).some((v) => isNonEmptyCell(v));
  if (!hasAnyValue) return null;

  return {
    rowNumber: headerRowIndex + rowIndex + 2, // actual sheet row number (1-based)
    raw,
    normalized,
  };
};

/**
 * Fetches sheet rows as {headers, rows}.
 * rows contain raw (original headers) and normalized (lowercased header keys) maps.
 */
const fetchSheetProducts = async ({ spreadsheetId, range } = {}) => {
  const sheets = getSheetsClient();
  const id = spreadsheetId || process.env.GOOGLE_SHEETS_SPREADSHEET_ID || SPREADSHEET_ID_DEFAULT;
  const sheetRange = range || process.env.GOOGLE_SHEETS_RANGE || 'Sheet1';

  let response;
  try {
    response = await sheets.spreadsheets.values.get({
      spreadsheetId: id,
      range: sheetRange,
      valueRenderOption: 'FORMATTED_VALUE',
      dateTimeRenderOption: 'FORMATTED_STRING',
    });
  } catch (err) {
    const message = err?.message || 'Failed to fetch Google Sheet data.';
    const code = err?.code || err?.response?.status;

    if (code === 403) {
      throw new Error(
        'Google Sheets access denied. Make sure the sheet is shared with the service account email and the Sheets API is enabled.'
      );
    }
    if (code === 404) {
      throw new Error(
        'Google Spreadsheet or range was not found. Check GOOGLE_SHEETS_SPREADSHEET_ID and GOOGLE_SHEETS_RANGE.'
      );
    }
    if (code === 400) {
      throw new Error(`Google Sheets request was invalid: ${message}`);
    }

    throw new Error(`Google Sheets API error: ${message}`);
  }

  const values = Array.isArray(response?.data?.values) ? response.data.values : [];
  if (values.length === 0) {
    return { headers: [], rows: [], spreadsheetId: id, range: sheetRange };
  }

  const headerRowIndex = detectHeaderRowIndex(values);
  if (headerRowIndex === -1) {
    return { headers: [], rows: [], spreadsheetId: id, range: sheetRange };
  }

  const headers = (values[headerRowIndex] || []).map((h) => String(h || '').trim());
  const rows = values
    .slice(headerRowIndex + 1)
    .map((row, index) => normalizeRow(headers, row, index, headerRowIndex))
    .filter(Boolean);

  return { headers, rows, spreadsheetId: id, range: sheetRange, headerRowNumber: headerRowIndex + 1 };
};

module.exports = {
  fetchSheetProducts,
  SPREADSHEET_ID_DEFAULT,
};
