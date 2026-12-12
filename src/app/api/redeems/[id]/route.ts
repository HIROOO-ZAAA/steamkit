import { createClient } from '@supabase/supabase-js';
import { NextRequest, NextResponse } from 'next/server';
import { resolveAuthenticatedCreator } from '@/lib/mediashare/creator-auth';

const supabase = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!
);

function unauthorized() {
  return NextResponse.json({ error: 'Unauthorized.' }, { status: 401 });
}

function notFound() {
  return NextResponse.json({ error: 'Redeem not found.' }, { status: 404 });
}

async function loadOwnedRedeem(id: string, creatorId: string) {
  const { data, error } = await supabase
    .from('redeems')
    .select('*')
    .eq('id', id)
    .eq('creator_id', creatorId)
    .maybeSingle();

  if (error) {
    return { response: NextResponse.json({ error: error.message }, { status: 500 }) };
  }

  if (!data) {
    return { response: notFound() };
  }

  return { data };
}

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const creatorId = await resolveAuthenticatedCreator(request);
    if (!creatorId) {
      return unauthorized();
    }

    const { id } = await params;
    const owned = await loadOwnedRedeem(id, creatorId);
    if ('response' in owned) {
      return owned.response;
    }

    return NextResponse.json({ redeem: owned.data });
  } catch (e) {
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}

export async function PUT(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const body = await request.json();
    const creatorId = await resolveAuthenticatedCreator(request);
    if (!creatorId) {
      return unauthorized();
    }

    const { id } = await params;
    const owned = await loadOwnedRedeem(id, creatorId);
    if ('response' in owned) {
      return owned.response;
    }

    const { title, description, type, cost, cooldown_seconds, max_per_stream, max_per_user_per_stream, config, status } = body;

    const updates: Record<string, unknown> = {};
    if (title !== undefined) updates.title = title;
    if (description !== undefined) updates.description = description;
    if (type !== undefined) updates.type = type;
    if (cost !== undefined) updates.cost = cost;
    if (cooldown_seconds !== undefined) updates.cooldown_seconds = cooldown_seconds;
    if (max_per_stream !== undefined) updates.max_per_stream = max_per_stream;
    if (max_per_user_per_stream !== undefined) updates.max_per_user_per_stream = max_per_user_per_stream;
    if (config !== undefined) updates.config = config;
    if (status !== undefined) updates.status = status;
    updates.updated_at = new Date().toISOString();

    const { data, error } = await supabase
      .from('redeems')
      .update(updates)
      .eq('id', id)
      .eq('creator_id', creatorId)
      .select()
      .single();

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 });
    }

    return NextResponse.json({ redeem: data });
  } catch (e) {
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}

export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const creatorId = await resolveAuthenticatedCreator(request);
    if (!creatorId) {
      return unauthorized();
    }

    const { id } = await params;
    const owned = await loadOwnedRedeem(id, creatorId);
    if ('response' in owned) {
      return owned.response;
    }

    const { data, error } = await supabase
      .from('redeems')
      .update({ status: 'deleted', updated_at: new Date().toISOString() })
      .eq('id', id)
      .eq('creator_id', creatorId)
      .select()
      .single();

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 });
    }

    return NextResponse.json({ redeem: data });
  } catch (e) {
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}
