# YouTube Live Integration Setup Guide

## Prerequisites
- Supabase project with StreamKit schema applied
- Google Cloud project
- YouTube channel with **live streaming enabled** (verified account, no strikes)

---

## 1. Google Cloud Console Setup

### Enable APIs
1. Go to [Google Cloud Console](https://console.cloud.google.com/)
2. Select/create your project
3. Navigate to **APIs & Services → Library**
4. Search and enable:
   - **YouTube Data API v3**
   - **YouTube Live Streaming API**

### Create OAuth 2.0 Credentials
1. Go to **APIs & Services → Credentials**
2. Click **+ Create Credentials → OAuth client ID**
3. Application type: **Web application**
4. Name: `StreamKit YouTube Live`
5. Authorized redirect URIs:
   - `http://localhost:3000/api/auth/youtube/callback` (dev)
   - `https://yourdomain.com/api/auth/youtube/callback` (prod)
6. Save → copy **Client ID** and **Client Secret**

### OAuth Consent Screen
1. Go to **APIs & Services → OAuth consent screen**
2. User Type: **External** (or Internal for Workspace)
3. Fill required fields (app name, support email, developer contact)
4. **Scopes** → Add:
   - `https://www.googleapis.com/auth/youtube.readonly`
   - `https://www.googleapis.com/auth/youtube`
   - `https://www.googleapis.com/auth/youtube.force-ssl`
5. **Test users** → Add your Google account(s) for development
6. **Publishing status**: Keep as "Testing" for dev, publish to "In production" for prod

---

## 2. Environment Variables

Add to `.env.local` (dev) or production environment:

```bash
# Google OAuth
NEXT_PUBLIC_GOOGLE_CLIENT_ID=your-client-id.apps.googleusercontent.com
GOOGLE_CLIENT_SECRET=your-client-secret
NEXT_PUBLIC_GOOGLE_REDIRECT_URI=http://localhost:3000/api/auth/youtube/callback

# Supabase (already configured)
NEXT_PUBLIC_SUPABASE_URL=your-supabase-url
NEXT_PUBLIC_SUPABASE_ANON_KEY=your-anon-key
SUPABASE_SERVICE_ROLE_KEY=your-service-role-key
```

**Never commit `.env.local`** — it's git-ignored.

---

## 3. Supabase Migrations

Run these **in order** in Supabase SQL Editor:

```sql
-- 1. Streamer settings (YouTube API key storage)
-- Run: supabase/migrations/20261210000001_streamer_settings.sql

-- 2. YouTube OAuth tokens (access/refresh tokens per creator)
-- Run: supabase/migrations/20261210000002_youtube_oauth_tokens.sql

-- 3. Streams table updates (live_status enum, updated_at, unique index)
-- Run: supabase/migrations/20261210000003_streams_update.sql

-- 4. Sync functions for background worker
-- Run: supabase/migrations/20261210000005_youtube_live_sync_cron.sql
```

Verify all 4 migrations show as "Success" in the SQL Editor.

### Enable pg_cron (for automated sync)
In Supabase SQL Editor:
```sql
create extension if not exists pg_cron;
```

Then create the scheduled job:
```sql
select cron.schedule(
  'youtube-live-sync',
  '*/5 * * * *',  -- every 5 minutes
  $$
  select public.streamkit_sync_youtube_live_status(creator_id)
  from public.youtube_oauth_tokens
  where expires_at > now() + interval '5 minutes';
  $$
);
```

---

## 4. Verify Setup

### Start Dev Server
```bash
npm run dev
```

### Test OAuth Flow
1. Open `http://localhost:3000/dashboard/integrations/youtube-live`
2. Click **"Connect YouTube Account"**
3. Sign in with your test Google account
4. Grant all requested permissions
5. Redirect back to dashboard → should show **"YouTube Connected"** with your channel(s)

### Test Stream Creation
1. Switch to **"Stream Manager"** tab
2. Click **"New Stream"**
3. Fill:
   - Stream Name: `Test Stream`
   - YouTube Channel ID: (from YouTube Studio → Settings → Channel → Advanced)
   - Default Title / Game (optional)
4. Click **"Save Configuration"**

### Test Go Live
1. On the stream card, click **"Go Live"**
2. Should create broadcast, bind stream (if video ID provided), transition to live
3. Status badge changes to **"LIVE"** with viewer count
4. Click **"View on YouTube"** → opens your live stream

### Test Background Worker (optional)
```bash
# Terminal 1: Dev server (already running)
npm run dev

# Terminal 2: Background sync worker
node scripts/youtube-live-sync.mjs
```
Worker logs should show sync activity every 5 minutes.

---

## 5. Production Deployment

### PM2 (with ecosystem.config.js)
```bash
pm2 start ecosystem.config.js
pm2 save
pm2 startup
```

### Environment Variables (Production)
Set in your deployment platform (Vercel, Docker, etc.):
- All `.env.local` vars above
- `NEXT_PUBLIC_GOOGLE_REDIRECT_URI=https://yourdomain.com/api/auth/youtube/callback`
- `NEXT_PUBLIC_APP_URL=https://yourdomain.com`

### Supabase Production
- Run same 4 migrations on production database
- Enable pg_cron and create cron job
- Verify RLS policies work with production auth

---

## 6. Troubleshooting

| Issue | Cause | Fix |
|-------|-------|-----|
| `oauth_not_configured` | Missing `NEXT_PUBLIC_GOOGLE_CLIENT_ID` | Add to `.env.local`, restart dev server |
| `redirect_uri_mismatch` | OAuth redirect URI doesn't match | Update in Google Cloud Console to exact URL |
| `access_denied` | User not in test users list | Add email to OAuth consent screen test users |
| `401 Unauthorized` on API calls | Token expired, refresh failed | Check `GOOGLE_CLIENT_SECRET` is correct; re-authenticate |
| `liveStreamingNotEnabled` | YouTube channel can't live stream | Verify channel: phone verified, no strikes, 24h since enable |
| Worker: `No OAuth tokens found` | Creator not connected | Complete OAuth flow in dashboard first |
| pg_cron job not running | Extension not enabled | Run `create extension if not exists pg_cron;` in SQL Editor |

---

## 7. Architecture Overview

```
┌─────────────────┐     ┌──────────────────┐     ┌────────────────────┐
│   Dashboard     │────▶│  OAuth Routes    │────▶│   Google OAuth     │
│ /youtube-live   │     │ /api/auth/youtube│     │   Consent Screen   │
└─────────────────┘     └────────┬─────────┘     └────────────────────┘
                                 │
                                 ▼
                        ┌──────────────────┐
                        │  youtube_oauth_  │
                        │  tokens table    │
                        └────────┬─────────┘
                                 │
                    ┌────────────┼────────────┐
                    ▼            ▼            ▼
           ┌──────────────┐ ┌──────────┐ ┌──────────────┐
           │ Broadcasts   │ │ Streams  │ │ Bind/Chat    │
           │ API /broad-  │ │ API      │ │ API /bind +  │
           │ casts        │ │ /streams │ │ liveChatId   │
           └──────────────┘ └──────────┘ └──────────────┘
                    │            │            │
                    └────────────┼────────────┘
                                 ▼
                        ┌──────────────────┐
                        │  YouTube Live    │
                        │  Streaming API   │
                        └──────────────────┘
                                 │
                    ┌────────────┼────────────┐
                    ▼            ▼            ▼
           ┌──────────────┐ ┌──────────┐ ┌──────────────┐
           │ Background   │ │ streams  │ │ Overlay Chat │
           │ Sync Worker  │ │ table    │ │ (SSE)        │
           │ (pm2)        │ │ updates  │ │              │
           └──────────────┘ └──────────┘ └──────────────┘
```

---

## 8. API Reference

### OAuth
- `GET /api/auth/youtube` — Initiate OAuth flow
- `GET /api/auth/youtube/callback` — Handle callback, store tokens

### Broadcasts
- `GET /api/youtube/broadcasts` — List broadcasts
- `GET /api/youtube/broadcasts?id=<id>` — Get single broadcast
- `POST /api/youtube/broadcasts` — Create broadcast
- `PATCH /api/youtube/broadcasts` — Transition status (testing/live/complete)

### Streams
- `GET /api/youtube/streams` — List streams
- `GET /api/youtube/streams?id=<id>` — Get single stream
- `POST /api/youtube/streams` — Create stream (reusable stream key)

### Bind
- `POST /api/youtube/bind` — Bind broadcast to stream, get liveChatId
- `GET /api/youtube/bind?broadcastId=<id>` — Get liveChatId for broadcast

---

## 9. Security Notes

- **Tokens stored server-side only** — `youtube_oauth_tokens` table has RLS + service_role access only
- **No `NEXT_PUBLIC_*` secrets** — Client ID is public, secret stays server-side
- **Token refresh** — Automatic 5-min buffer refresh in `lib/youtube/oauth.ts` and background worker
- **HTTPS required** for production OAuth redirect URIs

---

## 10. Related Files

| File | Purpose |
|------|---------|
| `src/lib/youtube/oauth.ts` | Token get/refresh/validate utilities |
| `src/lib/youtube/live.ts` | YouTube Live Streaming API wrapper |
| `src/app/api/youtube/*/route.ts` | REST API endpoints |
| `scripts/youtube-live-sync.mjs` | Background sync worker (pm2) |
| `supabase/migrations/2026121000000*.sql` | Database schema |
| `ecosystem.config.js` | PM2 process config |

---

*Last updated: 2026-12-10*