/**
 * Authentication and OAuth configuration for StreamKit.
 */

// YouTube Data API v3 scopes (read-only for chat polling, channel info)
export const YOUTUBE_DATA_SCOPE = "https://www.googleapis.com/auth/youtube.readonly";

// YouTube Live Streaming API scopes (required for broadcast create/manage)
export const YOUTUBE_LIVE_SCOPE = "https://www.googleapis.com/auth/youtube";
export const YOUTUBE_LIVE_FORCE_SSL_SCOPE = "https://www.googleapis.com/auth/youtube.force-ssl";

// Combined scopes for full YouTube Live integration
export const YOUTUBE_OAUTH_SCOPES = [
  "openid",
  "email",
  "profile",
  YOUTUBE_DATA_SCOPE,
  YOUTUBE_LIVE_SCOPE,
  YOUTUBE_LIVE_FORCE_SSL_SCOPE,
].join(" ");

// Legacy export for backwards compatibility
export const YOUTUBE_OAUTH_SCOPE = YOUTUBE_DATA_SCOPE;

export const GOOGLE_OAUTH_SCOPES = YOUTUBE_OAUTH_SCOPES;

export const GOOGLE_OAUTH_OPTIONS = {
  scopes: GOOGLE_OAUTH_SCOPES,
  queryParams: {
    access_type: "offline",
    prompt: "consent",
  },
};
