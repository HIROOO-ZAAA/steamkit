import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { bindBroadcast, getLiveChatId } from '@/lib/youtube/live'

async function getAccessToken(userId: string): Promise<string | null> {
  const supabase = createAdminClient()
  const { data: tokens } = await supabase
    .from('youtube_oauth_tokens')
    .select('access_token')
    .eq('creator_id', userId)
    .maybeSingle()
  return tokens?.access_token || null
}

export async function POST(request: Request) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()

  if (!user) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  try {
    const body = await request.json()
    const { broadcastId, streamId } = body

    if (!broadcastId || !streamId) {
      return NextResponse.json({ error: 'broadcastId and streamId required' }, { status: 400 })
    }

    const accessToken = await getAccessToken(user.id)
    if (!accessToken) {
      return NextResponse.json({ error: 'YouTube not connected' }, { status: 401 })
    }

    const broadcast = await bindBroadcast(accessToken, { broadcastId, streamId })

    // If the broadcast is live/testing, try to get the live chat ID
    let liveChatId = null
    if (broadcast.status.lifeCycleStatus === 'live' || broadcast.status.lifeCycleStatus === 'testing') {
      liveChatId = await getLiveChatId(accessToken, broadcastId)
    }

    return NextResponse.json({ broadcast, liveChatId })
  } catch (error) {
    console.error('[youtube/bind POST] failed', { userId: user.id, error })
    return NextResponse.json({ error: 'Failed to bind broadcast to stream' }, { status: 500 })
  }
}

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url)
  const broadcastId = searchParams.get('broadcastId')

  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()

  if (!user) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  if (!broadcastId) {
    return NextResponse.json({ error: 'broadcastId required' }, { status: 400 })
  }

  try {
    const accessToken = await getAccessToken(user.id)
    if (!accessToken) {
      return NextResponse.json({ error: 'YouTube not connected' }, { status: 401 })
    }

    const liveChatId = await getLiveChatId(accessToken, broadcastId)

    if (!liveChatId) {
      return NextResponse.json({ error: 'No active live chat' }, { status: 404 })
    }

    return NextResponse.json({ liveChatId })
  } catch (error) {
    console.error('[youtube/bind GET] failed', { userId: user.id, error })
    return NextResponse.json({ error: 'Failed to get live chat ID' }, { status: 500 })
  }
}