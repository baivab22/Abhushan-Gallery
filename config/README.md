# Server config (secrets)

Place your **Google service account JSON key** here for the "Add Products from Sheet" feature.

## Setup (local)
1. In Google Cloud, open your service account and create/download a JSON key.
2. Save it as:
   `server/config/google-sheets-service-account.json`
3. Open the JSON and copy the `client_email` value.
4. Share the Google Sheet with that `client_email` (Viewer access is enough).
5. Restart the backend server.

This folder/file is gitignored (`server/.gitignore` ignores `config/*.json` and `*.json` patterns for secrets). **Never commit the key.**

## Alternative (env)
Instead of a file, set one of these in `server/.env`:
- `GOOGLE_SHEETS_CREDENTIALS_FILE=/absolute/path/to/service-account.json`
- `GOOGLE_SHEETS_CREDENTIALS_JSON={"type":"service_account",...}`

Optional:
- `GOOGLE_SHEETS_SPREADSHEET_ID=1atWO3oJqh7RqZsXM4LUH-JjClrwcI-D0kK-t1SxnMSk`
- `GOOGLE_SHEETS_RANGE=Sheet1`
