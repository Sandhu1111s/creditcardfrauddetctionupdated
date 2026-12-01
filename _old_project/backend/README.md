# Flask fraud platform

The Flask service now owns prediction, authentication, user-scoped history, and
administration. The existing Random Forest, scaler, and feature-name artifacts
remain in this directory and are loaded from paths relative to `app.py`.

## Local setup

1. Use Python 3.11 or newer and create/activate a virtual environment.
2. From `backend`, run `pip install -r requirements.txt`.
3. Configure local variables in your shell:

   ```powershell
   $env:SECRET_KEY = (python -c "import secrets; print(secrets.token_hex(32))")
   $env:DATABASE_URL = "sqlite:///fraud_detection.db"
   $env:CORS_ORIGINS = "http://localhost:5500,http://127.0.0.1:5500"
   ```

4. Apply migrations and start Flask:

   ```powershell
   flask --app app db upgrade
   flask --app app run
   ```

5. Serve the static `test` directory on port 5500 (for example with the VS Code
   Live Server extension). `test/config.js` points at the local Flask server.
6. Create an administrator from the backend directory:

   ```powershell
   flask --app app create-admin
   ```

   The command prompts for the admin password without putting it in shell
   history. Public registration always creates a regular user.

## PostgreSQL / Supabase

Create a PostgreSQL database in Supabase, then set `DATABASE_URL` to its
connection string. Use the direct connection when the Render service supports
IPv6; otherwise use Supabase's session pooler. For example:

```text
postgresql://postgres:<password>@<host>:5432/postgres?sslmode=require
```

The service converts `postgresql://` to the psycopg 3 SQLAlchemy dialect. Keep
the URI in a secret environment variable and never commit the real database
password. After configuring the database, run `flask --app app db upgrade`.
`users`, `transactions`, and `prediction_details` are created by the checked-in
Alembic revision. Transaction model inputs are retained as JSON in the
`features` column; no card number, CVV, PIN, or banking credential fields are
accepted or stored.

## Render deployment

Create a Python web service with this repository:

- Root directory: `backend`
- Build command: `pip install -r requirements.txt`
- Start command: `flask --app app db upgrade && gunicorn --workers 2 --bind 0.0.0.0:$PORT app:app`

Set these Render environment variables:

| Variable | Value |
| --- | --- |
| `APP_ENV` | `production` |
| `SECRET_KEY` | At least 32 random bytes, generated outside source control |
| `DATABASE_URL` | Supabase PostgreSQL connection URI |
| `CORS_ORIGINS` | Exact deployed frontend origin(s), comma-separated |
| `COOKIE_SECURE` | `true` |
| `COOKIE_SAMESITE` | `None` for direct cross-site Netlify-to-Render requests |
| `FRAUD_THRESHOLD` | Optional model cutoff from `0` to `1`; defaults to `0.5` |
| `MODEL_VERSION` | Optional identifier for the deployed model artifact |
| `RATE_LIMIT_STORAGE_URI` | Use a managed Redis URL in production; defaults to per-process memory |

Render provides `PORT`. Do not enable Flask debug mode in production. A
production startup without `SECRET_KEY` or `DATABASE_URL` fails rather than
starting with an insecure fallback. For stable rate limits with multiple
workers/instances, configure managed Redis and set
`RATE_LIMIT_STORAGE_URI=rediss://...`.

## Netlify deployment

The site remains the existing static application under `test`. Configure
Netlify's `FRAUD_API_URL` environment variable to the HTTPS URL of the Render
Flask service (for example `https://your-service.onrender.com`). The checked-in
`netlify.toml` runs `write-config.js` during the build to generate `config.js`;
the API URL is not embedded in source control. Add the exact Netlify site origin
to Render's `CORS_ORIGINS`, including the scheme and no trailing slash, then
redeploy both services.

The browser sends credentialed requests. The Flask session cookie is HTTP-only,
secure in production, and has a seven-day lifetime. Direct Netlify/Render
origins require `SameSite=None; Secure`; some browsers restrict third-party
cookies regardless. For the most reliable login persistence, use a custom
frontend domain and a same-site API custom domain (such as
`app.example.com` and `api.example.com`) or a same-origin HTTPS proxy, then set
the precise CORS and cookie policy for that deployment.

## API outline

- `GET /api/csrf-token` starts a browser session and provides its CSRF token.
- `POST /api/auth/signup`, `POST /api/auth/login`, and `POST /api/auth/logout`
  manage accounts and signed Flask sessions. Unsafe API requests require the
  `X-CSRF-Token` header.
- `GET /api/auth/me`, `PATCH /api/profile`, and `POST /api/predict` require an
  active account.
- Dashboard, history, transaction details, and CSV export are scoped to the
  authenticated user.
- `/api/admin/*` is restricted to admin accounts and supports platform
  statistics, user search/activation, and platform transactions.

Prediction requests must contain exactly the existing 20 form features. The
backend validates finite numeric values, ranges, categorical choices, and
binary flags; it performs the model's one-hot feature alignment, applies the
existing scaler, obtains fraud probability from the model's class `1`, applies
the configured threshold, then persists the result and all model inputs
atomically. It rejects extra input keys, including card credential fields.

## Tests

From `backend`, run:

```powershell
python -m unittest -v
```

Tests use an isolated in-memory SQLite database and the existing model
artifacts; production uses the configured PostgreSQL database.
