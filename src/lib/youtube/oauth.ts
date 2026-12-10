import { createAdminClient } from '@/lib/supabase/admin'

export interface YouTubeOAuthTokens {
  access_token: string
  refresh_token: string
  expires_at: string
  scope: string[]
}

export async function getYouTubeTokens(creatorId: string): Promise<YouTubeOAuthTokens | null> {
  const admin = createAdminClient()
  const { data, error } = await admin
    .from('youtube_oauth_tokens')
    .select('access_token, refresh_token, expires_at, scope')
    .eq('creator_id', creatorId)
    .maybeSingle()

  if (error || !data) return null
  return data as YouTubeOAuthTokens
}

export async function refreshYouTubeAccessToken(creatorId: string): Promise<string | null> {
  const tokens = await getYouTubeTokens(creatorId)
  if (!tokens?.refresh_token) return null

  const clientId = process.env.GOOGLE_CLIENT_ID
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET

  if (!clientId || !clientSecret) {
    console.error('[youtube/oauth] GOOGLE_CLIENT_ID/SECRET not configured')
    return null
  }

  try {
    const res = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: clientId,
        client_secret: clientSecret,
        refresh_token: tokens.refresh_token,
        grant_type: 'refresh_token',
      }),
    })

    if (!res.ok) {
      const err = await res.json().catch(() => ({}))
      console.error('[youtube/oauth] refresh failed', {
        creatorId,
        status: res.status,
        error: err.error?.message ?? 'unknown',
      })
      return null
    }

    const data = await res.json()
    const newAccessToken = data.access_token as string
    const expiresIn = data.expires_in as number
    const newExpiresAt = new Date(Date.now() + expiresIn * 1000).toISOString()

    const admin = createAdminClient()
    const { error: updateError } = await admin
      .from('youtube_oauth_tokens')
      .update({
        access_token: newAccessToken,
        expires_at: newExpiresAt,
      })
      .eq('creator_id', creatorId)

    if (updateError) {
      console.error('[youtube/oauth] failed to update tokens', updateError)
      return null
    }

    return newAccessToken
  } catch (error) {
    console.error('[youtube/oauth] refresh exception', error)
    return null
  }
}

export async function getValidYouTubeAccessToken(creatorId: string): Promise<string | null> {
  const tokens = await getYouTubeTokens(creatorId)
  if (!tokens) return null

  const expiresAt = new Date(tokens.expires_at).getTime()
  const now = Date.now()
  const bufferMs = 5 * 60 * 1000 // 5 min buffer

  if (expiresAt - now > bufferMs) {
    return tokens.access_token
  }

  // Token expired or expiring soon, refresh it
  return refreshYouTubeAccessToken(creatorId)
}