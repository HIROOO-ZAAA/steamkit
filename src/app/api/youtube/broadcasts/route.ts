import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { createBroadcast, listBroadcasts, getBroadcast, transitionBroadcast } from '@/lib/youtube/live'

async function getAccessToken(userId: string): Promise<string | null> {
  const supabase = createAdminClient()
  const { data: tokens } = await supabase
    .from('youtube_oauth_tokens')
    .select('access_token')
    .eq('creator_id', userId)
    .maybeSingle()
  return tokens?.access_token || null
}

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url)
  const broadcastId = searchParams.get('id')
  const status = searchParams.get('status') as 'active' | 'upcoming' | 'completed' | 'all' | null

  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()

  if (!user) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  try {
    const accessToken = await getAccessToken(user.id)
    if (!accessToken) {
      return NextResponse.json({ error: 'YouTube not connected' }, { status: 401 })
    }

    if (broadcastId) {
      const broadcast = await getBroadcast(accessToken, broadcastId)
      if (!broadcast) {
        return NextResponse.json({ error: 'Broadcast not found' }, { status: 404 })
      }
      return NextResponse.json({ broadcast })
    }

    const broadcasts = await listBroadcasts(accessToken, { broadcastStatus: status ?? 'all', mine: true })
    return NextResponse.json({ broadcasts: broadcasts.items })
  } catch (error) {
    console.error('[youtube/broadcasts GET] failed', { userId: user.id, error })
    return NextResponse.json({ error: 'Failed to fetch broadcasts' }, { status: 500 })
  }
}

export async function POST(request: Request) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()

  if (!user) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  try {
    const body = await request.json()
    const { title, scheduledStartTime, privacyStatus } = body

    if (!title || !scheduledStartTime) {
      return NextResponse.json({ error: 'title and scheduledStartTime required' }, { status: 400 })
    }

    const accessToken = await getAccessToken(user.id)
    if (!accessToken) {
      return NextResponse.json({ error: 'YouTube not connected' }, { status: 401 })
    }

    const broadcast = await createBroadcast(accessToken, {
      title,
      scheduledStartTime,
      privacyStatus: privacyStatus ?? 'unlisted',
    })

    return NextResponse.json({ broadcast }, { status: 201 })
  } catch (error) {
    console.error('[youtube/broadcasts POST] failed', { userId: user.id, error })
    return NextResponse.json({ error: 'Failed to create broadcast' }, { status: 500 })
  }
}

export async function PATCH(request: Request) {
  const { searchParams } = new URL(request.url)
  const broadcastId = searchParams.get('id')
  const action = searchParams.get('action')

  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()

  if (!user) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  if (!broadcastId || !action) {
    return NextResponse.json({ error: 'id and action required' }, { status: 400 })
  }

  try {
    const accessToken = await getAccessToken(user.id)
    if (!accessToken) {
      return NextResponse.json({ error: 'YouTube not connected' }, { status: 401 })
    }

    let broadcast = null

    if (action === 'transition') {
      const body = await request.json()
      const { broadcastStatus } = body

      if (!['live', 'testing', 'complete'].includes(broadcastStatus)) {
        return NextResponse.json({ error: 'invalid broadcastStatus' }, { status: 400 })
      }

      broadcast = await transitionBroadcast(accessToken, {
        broadcastId,
        broadcastStatus: broadcastStatus as 'testing' | 'live' | 'complete',
      })
    }

    if (!broadcast) {
      return NextResponse.json({ error: 'Failed to update broadcast' }, { status: 500 })
    }

    return NextResponse.json({ broadcast })
  } catch (error) {
    console.error('[youtube/broadcasts PATCH] failed', { userId: user.id, broadcastId, error })
    return NextResponse.json({ error: 'Failed to update broadcast' }, { status: 500 })
  }
}