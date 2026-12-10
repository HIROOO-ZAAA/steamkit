# Remaining Security Audit Leads — Team Coordination

**Status**: Documented for team backlog — **outside code fix scope**  
**Issue**: L11 (local:0ce61bb6-fd92-448e-aaf2-96931d076246)  
**Date**: 2026-12-10  
**Branch**: rex-desk/docs/document-security-audit-leads

---

These four leads were identified during the security audit but require **infrastructure, configuration, or owner decisions** — not code changes alone. Each needs a dedicated ticket and owner coordination.

---

## Lead 1: Null-Tip Spin by Anonymous Callers (Database Authorization Gap)

### Plain-English Summary
Anyone who learns a valid overlay token (exposed in OBS browser source URLs) can spin the spin wheel **without a real tip** by calling the database RPC with `p_tip_id = null`. The function is granted to `anon`, so no authentication is required. This pollutes the spin audit trail and discloses wheel configuration.

### Evidence (VERIFIED from source)

| Location | Lines | Finding |
|----------|-------|---------|
| `supabase/migrations/20261015000002_draws_server_authoritative.sql` | 180-182, 235-265 | `streamkit_spin_wheel(p_token text, p_tip_id uuid DEFAULT null)` — `p_tip_id` optional; when null, **ALL** tip validation skipped (existence, payment_status, per-currency threshold) |
| Same file | 272-279 | Dedup check only runs `if p_tip_id IS NOT NULL` |
| Same file | 287-289 | Insert writes `tip_id = NULL` — partial unique index `spin_wheel_spins_one_per_tip` explicitly **excludes NULLs** (line 62-64) |
| Same file | 296 | `GRANT EXECUTE ON FUNCTION streamkit_spin_wheel TO anon, authenticated;` |

### Why Outside Code Fix Scope
- **Legitimate use case**: Creator manual spin from dashboard (`src/app/dashboard/widgets/spin-wheel/page.tsx:87`) calls RPC with `p_tip_id = null` — revoking `anon` blindly breaks this
- **Requires authorization design**: Options include (a) separate RPC for manual spin requiring `authenticated` + owner check, (b) signed JWT claim for manual spin, (c) rate-limit per token for null-tip calls
- **Owner decision needed**: Which approach fits product UX and threat model

### Impact
- Unlimited anonymous spins with valid token
- `spin_wheel_spins` audit table polluted with NULL tip rows
- Wheel configuration (slices, labels) disclosed via RPC return

### Proposed Fix Options
1. **Split RPC**: `streamkit_spin_wheel_manual(creator_id)` for dashboard (authenticated, owner check) + keep `streamkit_spin_wheel(token, tip_id)` for overlay (tip_id required, revoke anon)
2. **Add `p_manual boolean` flag**: When true, require `authenticated` role; when false, require valid tip
3. **Rate-limit null-tip calls per token** in application layer

### Verification Steps (Read-Only)
- [ ] Live DB: Confirm `streamkit_spin_wheel` grants include `anon`
- [ ] Live DB: Confirm `spin_wheel_spins` has rows with `tip_id IS NULL`
- [ ] Test: Call RPC with valid token + null tip_id from anon context — observe spin recorded

### Risks of Naive Fix
- Revoking `anon` execute breaks OBS overlay spin on real tips (overlay is anonymous by design)
- Adding auth check to existing RPC breaks creator manual spin workflow

---

## Lead 2: Historical Overlay URL Token Rotation (No Credential Rotation Mechanism)

### Plain-English Summary
Overlay tokens are **single, permanent bearer credentials** per creator. When a token is regenerated (or leaked), **all existing OBS browser sources using the old URL break immediately** — there is no dual-token grace period, no expiry, no rotation history. Tokens were copied from the old `profiles.overlay_token` column and never given rotation support.

### Evidence (VERIFIED from source)

| Location | Lines | Finding |
|----------|-------|---------|
| `supabase/migrations/20261001090000_overlays_credentials_table.sql` | 1-5 | `streamkit_overlay_credentials` — single `token` column, **no** `expires_at`, `revoked_at`, `previous_token`, `rotated_at` |
| Same file | 19-38 | Backfill DO block copies `profiles.overlay_token` → new table, then **drops the column** — one-time migration, no rotation path |
| `src/components/dashboard/ObsLinkRow.tsx` | 32-48 | Dashboard reads **current** token only; no "regenerate" UI, no history |
| `src/app/dashboard/widget-overlays/page.tsx` | 108-126 | Widget token (`widget_token`) same pattern — upsert on load, no rotation |
| `src/app/overlay/alerts/page.tsx` | 782-788 | Overlay detects token invalidation (401 from claim endpoint) and surfaces "re-copy your URL" — **reactive only** |

### Why Outside Code Fix Scope
- **Schema change required**: Add rotation columns, dual-token grace period logic
- **Migration complexity**: Existing tokens must remain valid during transition
- **Owner decision**: Grace period duration (hours? days?), notification to creator, audit log for rotations

### Impact
- Token leak → immediate full compromise until manually regenerated (no UI for this yet)
- Legitimate rotation (security hygiene) breaks live OBS sources
- No audit trail of when/why tokens changed

### Proposed Fix Options
1. **Dual-token grace period**: Add `previous_token`, `rotated_at`; accept either for configurable window (e.g., 24h); overlay RPC resolves both
2. **Token versioning**: `token_v1`, `token_v2` with explicit rotation endpoint; UI shows "Regenerate" with warning
3. **Short-lived signed URLs**: Replace bearer token with JWT (exp, creator_id, scope) — larger architecture change

### Verification Steps (Read-Only)
- [ ] Live DB: Confirm `streamkit_overlay_credentials` has no rotation columns
- [ ] Check: Any "Regenerate overlay token" UI in dashboard (search confirms none)
- [ ] Test: Regenerate token manually via SQL → observe OBS source breaks until URL updated

### Risks of Naive Fix
- Adding `expires_at` without grace period breaks all existing overlays instantly
- Dual-token logic in `streamkit_resolve_overlay` must be atomic to avoid race window

---

## Lead 3: Overlay Tokens Over HTTP (TLS/Ingress Configuration Required)

### Plain-English Summary
Overlay tokens are **bearer credentials passed in URL query parameters** (`?token=...`). In development they travel over `http://localhost:3000` (OBS configured for `127.0.0.1`), and in production the ecosystem uses a **Cloudflare quick tunnel** (`cloudflared tunnel --url http://127.0.0.1:3900`) which terminates TLS at the edge but the origin remains HTTP. Tokens leak to: proxy logs, browser history, Referer headers, network captures.

### Evidence (VERIFIED from source)

| Location | Lines | Finding |
|----------|-------|---------|
| `supabase/migrations/20261001090000_overlays_credentials_table.sql` | 74-75 | `streamkit_resolve_overlay(token)` granted to `anon` — token in URL query, resolved by anonymous RPC |
| `PROJECT_MEMORY.md` (lines ~780-804) | — | OBS live source URLs documented as `http://localhost:3000/overlay/alerts?token=...` |
| `ecosystem.config.js` | 40-54 | `cloudflared` quick tunnel: `--url http://127.0.0.1:3900` — **random *.trycloudflare.com hostname per restart**, origin HTTP |
| `next.config.ts` | 8-14 | `allowedDevOrigins: ["127.0.0.1", "localhost", "192.168.56.1"]` — dev explicitly allows non-localhost HTTP |
| `src/proxy.ts` | 57-68 | Middleware matcher excludes `_next` but **does not enforce HTTPS** or strip tokens from logs |

### Why Outside Code Fix Scope
- **Infrastructure config**: Requires HTTPS termination at ingress (Vercel, Cloudflare named tunnel, or reverse proxy), HSTS, secure cookie flags
- **Supabase config**: Site URL and redirect allowlist must be set to production HTTPS origin (noted in PROJECT_MEMORY.md)
- **OBS constraint**: OBS browser source must be given HTTPS URL; token in query string still visible in browser history — consider header-based auth for production

### Impact
- Token interception on any non-TLS hop (dev LAN, misconfigured proxy, tunnel restart)
- Referer leakage when overlay loads external assets (images, sounds)
- Browser history stores full URL with token

### Proposed Fix Options
1. **Production HTTPS ingress**: Named Cloudflare tunnel with custom domain, Vercel deployment, or nginx/Traefik with certs — enforce HTTPS, HSTS
2. **Token in header not query**: Overlay page reads token from `Authorization` header or cookie (requires Supabase Auth integration or custom middleware)
3. **Short-lived signed URLs**: JWT with `exp`, `creator_id`, `scope=overlay` — rotates per session, invalid on replay

### Verification Steps (Read-Only)
- [ ] Live: Confirm production deployment uses HTTPS (not quick tunnel)
- [ ] Live: Check Supabase Site URL setting matches production origin
- [ ] Dev: Verify `http://127.0.0.1:3000/overlay/alerts?token=...` works (expected for dev)

### Risks of Naive Fix
- Forcing HTTPS in `next.config.ts` breaks localhost OBS dev (OBS uses `127.0.0.1`, not `localhost`)
- Removing token from query without header/cookie alternative breaks anonymous overlay access

---

## Lead 4: Payment Rate Limits Trusting Forwarded IPs (Proxy Infrastructure Config)

### Plain-English Summary
Payment rate limiting uses `x-forwarded-for` header **without validating it came from a trusted proxy**. The first entry is used directly for the HMAC fingerprint. An attacker controlling the first hop (or sending requests directly to the origin bypassing the proxy) can spoof IPs and bypass per-IP limits on payment endpoints (KHQR, ABA, admin tiers).

### Evidence (VERIFIED from source)

| Location | Lines | Finding |
|----------|-------|---------|
| `src/lib/payments/rate-limit.ts` | 18-22 | `const address = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";` — **first entry trusted blindly** |
| Same file | 20-22 | Fingerprint = `HMAC_SHA256(service_role_key, scope:address)` — attacker-controlled address = attacker-controlled fingerprint |
| `supabase/migrations/20261001110000_payments_bakong_flow.sql` | 32-66 | `streamkit_allow_payment_request` — **service_role only**, correctly secured; trust boundary is the **app-layer fingerprint input** |
| Same file | 68-69 | RPC granted to `service_role` only — direct anon RPC blocked |

### Why Outside Code Fix Scope
- **Ingress/proxy responsibility**: The trusted proxy (Vercel, Cloudflare, nginx) must **overwrite/strip** client-supplied `X-Forwarded-For` and inject the real client IP
- **Application cannot distinguish** spoofed vs real header without knowing the proxy topology
- **Infrastructure config**: Requires platform-specific header normalization (Vercel: `x-forwarded-for` is already sanitized; Cloudflare: `CF-Connecting-IP`; nginx: `proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for`)

### Impact
- Attacker rotates spoofed first-hop IPs → fresh fingerprint per request → bypasses `payment_request_limits` on khqr, status, admin payment routes
- Legitimate rate limiting only works when deployed behind correctly configured proxy

### Proposed Fix Options
1. **Platform IP header**: Use Vercel's `x-vercel-forwarded-for` or Cloudflare's `CF-Connecting-IP` (validated at edge) instead of generic `x-forwarded-for`
2. **Proxy configuration**: Document required ingress config; add startup check that validates proxy headers match expected pattern
3. **Application-layer trust list**: Configure known proxy CIDR ranges; only trust `x-forwarded-for` when request comes from trusted proxy IP

### Verification Steps (Read-Only)
- [ ] Live: Check what `x-forwarded-for` contains on production payment requests
- [ ] Dev: Confirm `x-forwarded-for` is absent/empty on direct localhost requests (falls back to "unknown")
- [ ] Search: Grep for other uses of `x-forwarded-for` in payment/admin routes (19 files found — audit each)

### Risks of Naive Fix
- Switching to `CF-Connecting-IP` breaks if not behind Cloudflare
- Using `request.ip` (Next.js) may return internal proxy IP, not client
- Removing rate limit entirely removes protection

---

## Coordination & Next Steps

| Lead | Owner Needed | Ticket Priority | Blocking |
|------|--------------|-----------------|----------|
| 1. Null-tip spin | Backend/DB owner | High | Auth design decision |
| 2. Token rotation | Backend + Frontend | Medium | Schema migration + UI |
| 3. HTTPS ingress | DevOps/Platform | High | Production deployment config |
| 4. Proxy IP trust | DevOps + Backend | High | Ingress configuration |

### Suggested Ticket Creation
Create 4 Rex Desk tasks (project: streamkit, playbook: task) with:
- Parent: L11
- Tags: `security-audit`, `infrastructure`, `config`
- Each with: plain-English summary, file:line evidence, proposed fix options, verification steps

---

## Evidence Classification Key
- **VERIFIED** — supported by source code inspection in this repository
- **ASSUMPTION** — live database/deployment state not confirmed in this session
- **PROPOSED** — recommended fix not yet implemented
- **OUTDATED** — previously verified but may have drifted

> **Note**: Live Supabase grants, policies, and production deployment scheme were **not verified** in this session (no DB connection). Migrations prove intended state only — apply `supabase_schema.sql` then migrations in filename order to rebuild.