/**
 * YouTube Live Streaming API client for StreamKit.
 * Handles broadcast creation, management, and status transitions.
 */

export type YouTubeBroadcast = {
  id: string;
  snippet: {
    title: string;
    description: string;
    publishedAt: string;
    thumbnails: Record<string, { url: string; width: number; height: number }>;
    channelId: string;
    liveChatId: string;
  };
  status: {
    lifeCycleStatus: "complete" | "live" | "ready" | "testing" | "created";
    privacyStatus: "private" | "public" | "unlisted";
    recordingStatus: "recorded" | "none";
    concurrentViewers: number;
  };
  contentDetails: {
    boundStreamId: string | null;
    enableAutoStart: boolean;
    enableAutoStop: boolean;
    enableDvr: boolean;
    enableEmbed: boolean;
    enableContentEncryption: boolean;
    startWithSlate: boolean;
    recordFromStart: boolean;
  };
};

export type YouTubeStream = {
  id: string;
  snippet: {
    title: string;
    description: string;
    channelId: string;
  };
  cdn: {
    format: string;
    ingestionInfo: {
      streamName: string;
      ingestionAddress: string;
      backupIngestionAddress: string;
    };
  };
  status: {
    streamStatus: "active" | "inactive" | "ready";
    healthStatus: {
      status: "ok" | "no_data" | "test_passed" | "test_failed";
      lastUpdateTimeSeconds: string;
      configurationIssues: string[];
    };
  };
  contentDetails: {
    isReusable: boolean;
  };
};

export type CreateBroadcastParams = {
  title: string;
  description?: string;
  scheduledStartTime?: string; // ISO 8601
  privacyStatus?: "private" | "public" | "unlisted";
  enableAutoStart?: boolean;
  enableAutoStop?: boolean;
  enableDvr?: boolean;
  tags?: string[];
};

export type BroadcastTransitionParams = {
  broadcastId: string;
  broadcastStatus: "testing" | "live" | "complete";
};

export type BindBroadcastParams = {
  broadcastId: string;
  streamId: string;
};

export type YouTubeApiError = {
  error: {
    code: number;
    message: string;
    errors: Array<{
      domain: string;
      reason: string;
      message: string;
    }>;
  };
};

const YOUTUBE_API_BASE = "https://www.googleapis.com/youtube/v3";

function getAuthHeaders(accessToken: string): HeadersInit {
  return {
    Authorization: `Bearer ${accessToken}`,
    "Content-Type": "application/json",
  };
}

async function handleResponse<T>(response: Response): Promise<T> {
  if (!response.ok) {
    const error = await response.json().catch(() => ({})) as YouTubeApiError;
    throw new Error(
      error.error?.message || `YouTube API error: ${response.status}`
    );
  }
  return response.json();
}

/**
 * Create a new live broadcast
 */
export async function createBroadcast(
  accessToken: string,
  params: CreateBroadcastParams
): Promise<YouTubeBroadcast> {
  const body = {
    snippet: {
      title: params.title,
      description: params.description || "",
      scheduledStartTime: params.scheduledStartTime || new Date().toISOString(),
    },
    status: {
      privacyStatus: params.privacyStatus || "public",
      selfDeclaredMadeForKids: false,
    },
    contentDetails: {
      enableAutoStart: params.enableAutoStart ?? true,
      enableAutoStop: params.enableAutoStop ?? true,
      enableDvr: params.enableDvr ?? true,
      enableEmbed: true,
      enableContentEncryption: false,
      startWithSlate: false,
      recordFromStart: true,
    },
  };

  const response = await fetch(
    `${YOUTUBE_API_BASE}/liveBroadcasts?part=snippet,status,contentDetails`,
    {
      method: "POST",
      headers: getAuthHeaders(accessToken),
      body: JSON.stringify(body),
    }
  );

  return handleResponse<YouTubeBroadcast>(response);
}

/**
 * Get a live broadcast by ID
 */
export async function getBroadcast(
  accessToken: string,
  broadcastId: string
): Promise<YouTubeBroadcast | null> {
  const response = await fetch(
    `${YOUTUBE_API_BASE}/liveBroadcasts?part=snippet,status,contentDetails&id=${broadcastId}`,
    {
      headers: { Authorization: `Bearer ${accessToken}` },
    }
  );

  const data = await handleResponse<{ items: YouTubeBroadcast[] }>(response);
  return data.items?.[0] || null;
}

/**
 * List live broadcasts for the authenticated channel
 */
export async function listBroadcasts(
  accessToken: string,
  options: {
    broadcastStatus?: "active" | "upcoming" | "completed" | "all";
    mine?: boolean;
    maxResults?: number;
    pageToken?: string;
  } = {}
): Promise<{
  items: YouTubeBroadcast[];
  nextPageToken?: string;
  pageInfo: { totalResults: number; resultsPerPage: number };
}> {
  const params = new URLSearchParams({
    part: "snippet,status,contentDetails",
    maxResults: String(options.maxResults || 50),
  });

  if (options.broadcastStatus && options.broadcastStatus !== "all") {
    params.set("broadcastStatus", options.broadcastStatus);
  }
  if (options.mine) params.set("mine", "true");
  if (options.pageToken) params.set("pageToken", options.pageToken);

  const response = await fetch(
    `${YOUTUBE_API_BASE}/liveBroadcasts?${params.toString()}`,
    {
      headers: { Authorization: `Bearer ${accessToken}` },
    }
  );

  return handleResponse(response);
}

/**
 * Update a live broadcast (title, description, privacy, etc.)
 */
export async function updateBroadcast(
  accessToken: string,
  broadcastId: string,
  updates: Partial<CreateBroadcastParams>
): Promise<YouTubeBroadcast> {
  // First get current broadcast to preserve unchanged fields
  const current = await getBroadcast(accessToken, broadcastId);
  if (!current) throw new Error("Broadcast not found");

  const body = {
    id: broadcastId,
    snippet: {
      title: updates.title ?? current.snippet.title,
      description: updates.description ?? current.snippet.description,
      scheduledStartTime: updates.scheduledStartTime ?? current.snippet.publishedAt,
    },
    status: {
      privacyStatus: updates.privacyStatus ?? current.status.privacyStatus,
      selfDeclaredMadeForKids: false,
    },
    contentDetails: current.contentDetails,
  };

  const response = await fetch(
    `${YOUTUBE_API_BASE}/liveBroadcasts?part=snippet,status,contentDetails`,
    {
      method: "PUT",
      headers: getAuthHeaders(accessToken),
      body: JSON.stringify(body),
    }
  );

  return handleResponse<YouTubeBroadcast>(response);
}

/**
 * Transition broadcast status (testing -> live -> complete)
 */
export async function transitionBroadcast(
  accessToken: string,
  params: BroadcastTransitionParams
): Promise<YouTubeBroadcast> {
  const response = await fetch(
    `${YOUTUBE_API_BASE}/liveBroadcasts/transition?part=status&id=${params.broadcastId}&broadcastStatus=${params.broadcastStatus}`,
    {
      method: "POST",
      headers: getAuthHeaders(accessToken),
    }
  );

  return handleResponse<YouTubeBroadcast>(response);
}

/**
 * Bind a broadcast to a stream
 */
export async function bindBroadcast(
  accessToken: string,
  params: BindBroadcastParams
): Promise<YouTubeBroadcast> {
  const response = await fetch(
    `${YOUTUBE_API_BASE}/liveBroadcasts/bind?part=id,contentDetails&id=${params.broadcastId}&streamId=${params.streamId}`,
    {
      method: "POST",
      headers: getAuthHeaders(accessToken),
    }
  );

  return handleResponse<YouTubeBroadcast>(response);
}

/**
 * Unbind a broadcast from its stream
 */
export async function unbindBroadcast(
  accessToken: string,
  broadcastId: string
): Promise<YouTubeBroadcast> {
  const response = await fetch(
    `${YOUTUBE_API_BASE}/liveBroadcasts/bind?part=id,contentDetails&id=${broadcastId}`,
    {
      method: "POST",
      headers: getAuthHeaders(accessToken),
      body: JSON.stringify({ streamId: "" }),
    }
  );

  return handleResponse<YouTubeBroadcast>(response);
}

/**
 * Create a new live stream (reusable stream key)
 */
export async function createStream(
  accessToken: string,
  params: {
    title: string;
    description?: string;
    isReusable?: boolean;
  }
): Promise<YouTubeStream> {
  const body = {
    snippet: {
      title: params.title,
      description: params.description || "",
    },
    cdn: {
      format: "1080p",
      frameRate: "60fps",
      ingestionType: "rtmp",
      resolution: "1080p",
    },
    contentDetails: {
      isReusable: params.isReusable ?? true,
    },
  };

  const response = await fetch(
    `${YOUTUBE_API_BASE}/liveStreams?part=snippet,cdn,contentDetails,status`,
    {
      method: "POST",
      headers: getAuthHeaders(accessToken),
      body: JSON.stringify(body),
    }
  );

  return handleResponse<YouTubeStream>(response);
}

/**
 * Get a live stream by ID
 */
export async function getStream(
  accessToken: string,
  streamId: string
): Promise<YouTubeStream | null> {
  const response = await fetch(
    `${YOUTUBE_API_BASE}/liveStreams?part=snippet,cdn,contentDetails,status&id=${streamId}`,
    {
      headers: { Authorization: `Bearer ${accessToken}` },
    }
  );

  const data = await handleResponse<{ items: YouTubeStream[] }>(response);
  return data.items?.[0] || null;
}

/**
 * List live streams for the authenticated channel
 */
export async function listStreams(
  accessToken: string,
  options: {
    mine?: boolean;
    maxResults?: number;
    pageToken?: string;
  } = {}
): Promise<{
  items: YouTubeStream[];
  nextPageToken?: string;
}> {
  const params = new URLSearchParams({
    part: "snippet,cdn,contentDetails,status",
    maxResults: String(options.maxResults || 50),
  });

  if (options.mine) params.set("mine", "true");
  if (options.pageToken) params.set("pageToken", options.pageToken);

  const response = await fetch(
    `${YOUTUBE_API_BASE}/liveStreams?${params.toString()}`,
    {
      headers: { Authorization: `Bearer ${accessToken}` },
    }
  );

  return handleResponse(response);
}

/**
 * Delete a live broadcast
 */
export async function deleteBroadcast(
  accessToken: string,
  broadcastId: string
): Promise<void> {
  const response = await fetch(
    `${YOUTUBE_API_BASE}/liveBroadcasts?id=${broadcastId}`,
    {
      method: "DELETE",
      headers: getAuthHeaders(accessToken),
    }
  );

  if (!response.ok) {
    const error = await response.json().catch(() => ({})) as YouTubeApiError;
    throw new Error(error.error?.message || "Failed to delete broadcast");
  }
}

/**
 * Delete a live stream
 */
export async function deleteStream(
  accessToken: string,
  streamId: string
): Promise<void> {
  const response = await fetch(
    `${YOUTUBE_API_BASE}/liveStreams?id=${streamId}`,
    {
      method: "DELETE",
      headers: getAuthHeaders(accessToken),
    }
  );

  if (!response.ok) {
    const error = await response.json().catch(() => ({})) as YouTubeApiError;
    throw new Error(error.error?.message || "Failed to delete stream");
  }
}

/**
 * Get live chat ID for a broadcast
 */
export async function getLiveChatId(
  accessToken: string,
  broadcastId: string
): Promise<string | null> {
  const broadcast = await getBroadcast(accessToken, broadcastId);
  return broadcast?.snippet.liveChatId || null;
}

/**
 * Refresh OAuth access token using refresh token
 */
export async function refreshAccessToken(
  clientId: string,
  clientSecret: string,
  refreshToken: string
): Promise<{
  access_token: string;
  expires_in: number;
  token_type: string;
  scope: string;
}> {
  const response = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      refresh_token: refreshToken,
      grant_type: "refresh_token",
    }),
  });

  if (!response.ok) {
    const error = await response.json().catch(() => ({})) as YouTubeApiError;
    throw new Error(error.error?.message || "Failed to refresh token");
  }

  return response.json();
}

/**
 * Validate if an access token is still valid
 */
export async function validateAccessToken(accessToken: string): Promise<boolean> {
  const response = await fetch(
    `${YOUTUBE_API_BASE}/channels?part=id&mine=true`,
    {
      headers: { Authorization: `Bearer ${accessToken}` },
    }
  );

  return response.ok;
}