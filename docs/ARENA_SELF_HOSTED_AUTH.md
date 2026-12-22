# Self-Hosted Are.na Authentication Guide for loc.al

loc.al uses Are.na as the source of truth for your profile (`@username`, display name, locally mirrored profile photo, bio, channels, and Following/Followers lists). You do not need to create a separate local username or password before connecting Are.na.

Choose one of the two authentication methods below.

---

## Option 1: Read & Write Personal Access Token (Recommended, Zero-Config)

Best for local (`http://localhost:3080`), LAN (`http://192.168.x.x:3080`), and Tailscale (`http://100.78.162.22:3080`) deployments. Works immediately with zero OAuth app registration or HTTPS domain setup.

1. Open `https://www.are.na/settings/personal-access-tokens` while signed in to Are.na.
2. Create a new Personal Access Token with **Read & Write** access (required for two-way sync and pushing new blocks or channel edits back to Are.na).
3. Open `/login` (or `/setup`) on your loc.al instance and paste the token into **Are.na Access Token (Read & Write)**.
4. Click **Continue with token**. loc.al verifies the token against `GET https://api.are.na/v3/me`, encrypts it at rest with AES-256-GCM (`SESSION_ENCRYPTION_KEY`), mirrors your Are.na profile locally, issues an `HttpOnly` session cookie, and begins syncing.

Note: If you paste a read-only token, loc.al will warn you that two-way writes are unavailable and offer a **Continue read-only anyway** option for pull-only mirroring.

---

## Option 2: Self-Hosted Are.na OAuth 2.0 Sign-In (Optional)

Enable the **"Sign in with Are.na (OAuth 2.0)"** button on `/login` and `/setup` so you can sign in via an Are.na authorization popup (PKCE `S256` with `write` scope).

### Step 1: Register an Are.na OAuth Application

1. Visit `https://dev.are.na/oauth/applications` (or `https://www.are.na/oauth/applications`) and create a new application.
2. Set the **Callback URL** to `<APP_URL>/api/auth/arena/callback`, matching the exact origin where you open loc.al in your browser:
   - Local desktop browser: `http://localhost:3080/api/auth/arena/callback`
   - Tailscale MagicDNS / HTTPS Serve: `https://<your-tailscale-host>/api/auth/arena/callback`
   - Custom reverse proxy domain: `https://local.example.com/api/auth/arena/callback`
   - Tailscale IP over HTTP (if allowed by your OAuth app): `http://100.78.162.22:3080/api/auth/arena/callback`
3. Copy the generated **Client ID** and **Client Secret**.

### Step 2: Configure Environment Variables

Add or update these variables in `D:\Jellyserve\docker-compose.yml` (or your `.env` file alongside it):

```env
APP_URL="http://localhost:3080"
ARENA_OAUTH_CLIENT_ID="your_arena_oauth_client_id"
ARENA_OAUTH_CLIENT_SECRET="your_arena_oauth_client_secret"
SESSION_ENCRYPTION_KEY="your_64_char_hex_key"
```

When running behind a reverse proxy (Caddy, Nginx, Traefik, or Tailscale Serve), set `APP_URL` to your external `https://...` origin and set `TRUST_PROXY_HEADERS="true"` so protocol-aware cookies (`Secure; SameSite=None` on HTTPS vs `SameSite=Lax` on plain HTTP) and CSRF origin checks match your public URL.

### Step 3: Recreate the Container

Apply the updated environment variables by recreating the `loc-al` service:

```bash
docker compose up -d --force-recreate loc-al
```

Once restarted, `/login` and `/setup` automatically display the **Sign in with Are.na (OAuth 2.0)** button.

---

## Troubleshooting

- **Callback URL mismatch**: Check the exact URL shown under **Self-host with Are.na OAuth 2.0?** on `/login` (derived from `APP_URL`, or `BASE_URL`, or `http://localhost:<PORT>`) and confirm it matches your Are.na OAuth app's Callback URL character-for-character.
- **Popups blocked**: Allow popups for your loc.al origin or use Option 1 (Read & Write Personal Access Token).
- **Local password fallback**: Existing local accounts with a password can still sign in anytime via the collapsed **Local password sign-in** disclosure at the bottom of `/login`.
