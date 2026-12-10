import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { createStream, listStreams, getStream } from '@/lib/youtube/live'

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
  const streamId = searchParams.get('id')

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

    if (streamId) {
      const stream = await getStream(accessToken, streamId)
      if (!stream) {
        return NextResponse.json({ error: 'Stream not found' }, { status: 404 })
      }
      return NextResponse.json({ stream })
    }

    const streams = await listStreams(accessToken, { mine: true })
    return NextResponse.json({ streams: streams.items })
  } catch (error) {
    console.error('[youtube/streams GET] failed', { userId: user.id, error })
    return NextResponse.json({ error: 'Failed to fetch streams' }, { status: 500 })
  }
}

export async function POST(request: Request) {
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

    const body = await request.json()
    const { title } = body

    if (!title) {
      return NextResponse.json({ error: 'title required' }, { status: 400 })
    }

    const stream = await createStream(accessToken, { title })

    if (!stream) {
      return NextResponse.json({ error: 'Failed to create stream' }, { status: 500 })
    }

    return NextResponse.json({ stream }, { status: 201 })
  } catch (error) {
    console.error('[youtube/streams POST] failed', { userId: user.id, error })
    return NextResponse.json({ error: 'Failed to create stream' }, { status: 500 })
  }
}