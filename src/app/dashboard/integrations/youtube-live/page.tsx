"use client";

import { useEffect, useState, useCallback, useRef } from "react";
import { useRouter } from "next/navigation";
import {
  Check,
  Loader2,
  LogOut,
  MessageSquare,
  Play,
  Settings,
  X,
  Zap,
  AlertCircle,
  RefreshCw,
  Video,
  Globe,
  Trash2,
  ExternalLink,
  HelpCircle,
} from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import PageHeader from "@/components/ui/PageHeader";
import styles from "./youtube-live.module.css";

type YouTubeChannel = {
  id: string;
  title: string;
  description: string;
  thumbnail_url: string;
  subscriber_count: string;
  video_count: string;
};

type YouTubeStream = {
  id: string;
  username: string;
  youtube_channel_id: string;
  youtube_video_id: string | null;
  live_status: string;
  viewer_count: number;
  thumbnail_url: string;
  created_at: string;
};

type StreamFormData = {
  username: string;
  youtube_channel_id: string;
  youtube_video_id: string;
  title: string;
  game: string;
};

const YOUTUBE_OAUTH_URL = "/api/auth/youtube";

export default function YouTubeLivePage() {
  const router = useRouter();
  const [supabase] = useState(() => createClient());
  const [loading, setLoading] = useState(true);
  const [oauthLoading, setOauthLoading] = useState(false);
  const [streamsLoading, setStreamsLoading] = useState(false);
  const [channelsLoading, setChannelsLoading] = useState(false);
  const [goLiveLoading, setGoLiveLoading] = useState<string | null>(null);

  const [oauthConnected, setOauthConnected] = useState(false);
  const [channels, setChannels] = useState<YouTubeChannel[]>([]);
  const [selectedChannelId, setSelectedChannelId] = useState("");
  const [streams, setStreams] = useState<YouTubeStream[]>([]);
  const [showStreamForm, setShowStreamForm] = useState(false);
  const [streamForm, setStreamForm] = useState<StreamFormData>({
    username: "",
    youtube_channel_id: "",
    youtube_video_id: "",
    title: "Live Stream",
    game: "Just Chatting",
  });
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const [activeTab, setActiveTab] = useState<"connect" | "streams">("connect");

  const refreshAccessToken = useCallback(async (): Promise<boolean> => {
    try {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) return false;

      const { data: tokens } = await supabase
        .from("youtube_oauth_tokens")
        .select("refresh_token")
        .eq("creator_id", user.id)
        .maybeSingle();

      if (!tokens?.refresh_token) return false;

      const clientId = process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID;
      const clientSecret = process.env.GOOGLE_CLIENT_SECRET;

      if (!clientId || !clientSecret) return false;

      const res = await fetch("https://oauth2.googleapis.com/token", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          client_id: clientId,
          client_secret: clientSecret,
          refresh_token: tokens.refresh_token,
          grant_type: "refresh_token",
        }),
      });

      if (!res.ok) return false;

      const data = await res.json();
      const expiresAt = new Date(Date.now() + (data.expires_in || 3600) * 1000).toISOString();

      await supabase
        .from("youtube_oauth_tokens")
        .update({
          access_token: data.access_token,
          expires_at: expiresAt,
          updated_at: new Date().toISOString(),
        })
        .eq("creator_id", user.id);

      return true;
    } catch {
      return false;
    }
  }, [supabase]);

  // Use ref to allow recursive call after refresh
  const loadChannelsRef = useRef<() => Promise<void>>(async () => {});

  const loadChannels = useCallback(async () => {
    setChannelsLoading(true);
    try {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) return;

      const { data: tokens } = await supabase
        .from("youtube_oauth_tokens")
        .select("access_token")
        .eq("creator_id", user.id)
        .maybeSingle();

      if (!tokens?.access_token) return;

      const res = await fetch(
        `https://www.googleapis.com/youtube/v3/channels?part=snippet,statistics&mine=true&access_token=${tokens.access_token}`,
        { cache: "no-store" }
      );

      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        if (res.status === 401) {
          // Token expired, try to refresh
          await refreshAccessToken();
          return loadChannelsRef.current?.();
        }
        throw new Error(err.error?.message || "Failed to fetch channels");
      }

      const data = await res.json();
      type ChannelItem = {
        id: string;
        snippet?: { title?: string; description?: string; thumbnails?: Record<string, { url: string }> };
        statistics?: { subscriberCount?: string; videoCount?: string };
      };
      const channelList = (data.items ?? []).map((item: ChannelItem) => ({
        id: item.id,
        title: item.snippet?.title || "Unknown Channel",
        description: item.snippet?.description || "",
        thumbnail_url: item.snippet?.thumbnails?.high?.url || item.snippet?.thumbnails?.default?.url || "",
        subscriber_count: item.statistics?.subscriberCount || "0",
        video_count: item.statistics?.videoCount || "0",
      }));
      setChannels(channelList);
      if (channelList.length > 0 && !selectedChannelId) {
        setSelectedChannelId(channelList[0].id);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load channels");
    } finally {
      setChannelsLoading(false);
    }
  }, [supabase, selectedChannelId, refreshAccessToken]);

  // Initialize ref after loadChannels is defined
  useEffect(() => {
    loadChannelsRef.current = loadChannels;
  }, [loadChannels]);

  const loadStreams = useCallback(async () => {
    setStreamsLoading(true);
    try {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) return;

      const admin = supabase;
      const { data, error } = await admin
        .from("streams")
        .select("id, username, youtube_channel_id, youtube_video_id, live_status, viewer_count, thumbnail_url, created_at")
        .eq("creator_id", user.id)
        .order("live_status", { ascending: false })
        .order("created_at", { ascending: false });

      if (error) throw error;
      setStreams(data ?? []);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load streams");
    } finally {
      setStreamsLoading(false);
    }
  }, [supabase]);

  useEffect(() => {
    async function load() {
      try {
        const { data: { user } } = await supabase.auth.getUser();
        if (!user) {
          setError("Not signed in");
          setLoading(false);
          return;
        }

        // Check if OAuth tokens exist
        const { data: tokens } = await supabase
          .from("youtube_oauth_tokens")
          .select("creator_id")
          .eq("creator_id", user.id)
          .maybeSingle();

        setOauthConnected(!!tokens);

        if (tokens) {
          await loadChannels();
          await loadStreams();
        }
      } catch (e) {
        setError(e instanceof Error ? e.message : "Failed to load");
      } finally {
        setLoading(false);
      }
    }
    load();
  }, [supabase, loadChannels, loadStreams]);

  function handleOAuthConnect() {
    setOauthLoading(true);
    router.push(YOUTUBE_OAUTH_URL);
  }

  async function handleDisconnect() {
    setOauthLoading(true);
    setError("");
    try {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) throw new Error("Not signed in");

      const { error } = await supabase
        .from("youtube_oauth_tokens")
        .delete()
        .eq("creator_id", user.id);

      if (error) throw error;

      setOauthConnected(false);
      setChannels([]);
      setStreams([]);
      setSelectedChannelId("");
      setSuccess("YouTube account disconnected");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to disconnect");
    } finally {
      setOauthLoading(false);
    }
  }

  async function handleSaveStream(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    setSuccess("");

    try {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) throw new Error("Not signed in");

      const admin = supabase;
      const { data: stream, error } = await admin
        .from("streams")
        .insert({
          creator_id: user.id,
          username: streamForm.username.trim(),
          youtube_channel_id: streamForm.youtube_channel_id.trim(),
          youtube_video_id: streamForm.youtube_video_id.trim() || null,
          live_status: "none",
          viewer_count: 0,
          thumbnail_url: "",
        })
        .select("id, username, youtube_channel_id, youtube_video_id, live_status, viewer_count, thumbnail_url, created_at")
        .single();

      if (error) throw error;

      setStreams((prev) => [stream, ...prev]);
      setShowStreamForm(false);
      setStreamForm({ username: "", youtube_channel_id: "", youtube_video_id: "", title: "Live Stream", game: "Just Chatting" });
      setSuccess("Stream configuration saved");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to save stream");
    }
  }

  async function handleGoLive(streamId: string) {
    setGoLiveLoading(streamId);
    setError("");
    setSuccess("");

    try {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) throw new Error("Not signed in");

      const stream = streams.find((s) => s.id === streamId);
      if (!stream) throw new Error("Stream not found");

      // Get OAuth tokens
      const { data: tokens } = await supabase
        .from("youtube_oauth_tokens")
        .select("access_token")
        .eq("creator_id", user.id)
        .maybeSingle();

      if (!tokens?.access_token) throw new Error("YouTube not connected");

      // Create live broadcast - use stream's title, not form title
      const broadcastRes = await fetch(
        "https://www.googleapis.com/youtube/v3/liveBroadcasts?part=snippet,status,contentDetails&access_token=" + tokens.access_token,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            snippet: {
              title: stream.username || "Live Stream",
              scheduledStartTime: new Date().toISOString(),
            },
            status: {
              privacyStatus: "public",
              selfDeclaredMadeForKids: false,
            },
            contentDetails: {
              enableAutoStart: true,
              enableAutoStop: true,
            },
          }),
        }
      );

      if (!broadcastRes.ok) {
        const err = await broadcastRes.json().catch(() => ({}));
        const errorMessage = err.error?.message || "Failed to create broadcast";

        // YouTube API specific error: user not enabled for live streaming
        if (errorMessage?.includes("not enabled for live streaming")) {
          setError(
            "YouTube live streaming not enabled for this channel. Please go to YouTube Studio → Settings → Feature eligibility and enable 'Live Streaming' for your channel."
          );
        } else if (broadcastRes.status === 401) {
          const refreshed = await refreshAccessToken();
          if (refreshed) return handleGoLive(streamId);
          setError("Authentication failed. Please reconnect your YouTube account.");
        } else {
          setError(errorMessage || "Failed to create broadcast");
        }
        return;
      }

      const broadcast = await broadcastRes.json();
      const broadcastId = broadcast.id;

      // Bind broadcast to stream (if video ID exists)
      if (stream.youtube_video_id) {
        const bindRes = await fetch(
          `https://www.googleapis.com/youtube/v3/liveBroadcasts/bind?part=id,contentDetails&id=${broadcastId}&streamId=${stream.youtube_video_id}&access_token=${tokens.access_token}`,
          { method: "POST" }
        );

        if (!bindRes.ok) {
          const err = await bindRes.json().catch(() => ({}));
          console.warn("[youtube-live] Bind failed:", err.error?.message);
        }
      }

      // Transition to live
      const transitionRes = await fetch(
        `https://www.googleapis.com/youtube/v3/liveBroadcasts/transition?part=status&id=${broadcastId}&broadcastStatus=live&access_token=${tokens.access_token}`,
        { method: "POST" }
      );

      if (!transitionRes.ok) {
        const err = await transitionRes.json().catch(() => ({}));
        throw new Error(err.error?.message || "Failed to go live");
      }

      // Update local stream status
      await supabase
        .from("streams")
        .update({
          youtube_video_id: broadcastId,
          live_status: "live",
          updated_at: new Date().toISOString(),
        })
        .eq("id", streamId);

      await loadStreams();
      setSuccess("Broadcast started! You are now live on YouTube.");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to go live");
    } finally {
      setGoLiveLoading(null);
    }
  }

  async function handleEndLive(streamId: string) {
    setGoLiveLoading(streamId);
    setError("");
    setSuccess("");

    try {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) throw new Error("Not signed in");

      const stream = streams.find((s) => s.id === streamId);
      if (!stream?.youtube_video_id) throw new Error("No active broadcast");

      const { data: tokens } = await supabase
        .from("youtube_oauth_tokens")
        .select("access_token")
        .eq("creator_id", user.id)
        .maybeSingle();

      if (!tokens?.access_token) throw new Error("YouTube not connected");

      const transitionRes = await fetch(
        `https://www.googleapis.com/youtube/v3/liveBroadcasts/transition?part=status&id=${stream.youtube_video_id}&broadcastStatus=complete&access_token=${tokens.access_token}`,
        { method: "POST" }
      );

      if (!transitionRes.ok) {
        const err = await transitionRes.json().catch(() => ({}));
        throw new Error(err.error?.message || "Failed to end broadcast");
      }

      await supabase
        .from("streams")
        .update({
          live_status: "completed",
          updated_at: new Date().toISOString(),
        })
        .eq("id", streamId);

      await loadStreams();
      setSuccess("Broadcast ended");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to end broadcast");
    } finally {
      setGoLiveLoading(null);
    }
  }

  async function handleDeleteStream(streamId: string) {
    if (!window.confirm("Delete this stream configuration?")) return;

    try {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) throw new Error("Not signed in");

      const { error } = await supabase
        .from("streams")
        .delete()
        .eq("id", streamId)
        .eq("creator_id", user.id);

      if (error) throw error;

      setStreams((prev) => prev.filter((s) => s.id !== streamId));
      setSuccess("Stream deleted");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to delete stream");
    }
  }

  function getLiveStatusBadge(status: string) {
    const variants: Record<string, { label: string; class: string }> = {
      live: { label: "LIVE", class: styles.badgeLive },
      none: { label: "READY", class: styles.badgeReady },
      completed: { label: "ENDED", class: styles.badgeEnded },
      testing: { label: "TESTING", class: styles.badgeTesting },
    };
    return variants[status] || { label: status.toUpperCase(), class: styles.badgeReady };
  }

  if (loading) {
    return (
      <div className={styles.screen}>
        <div className={styles.loader} role="status" aria-live="polite" aria-label="Loading YouTube Live">
          <div className={styles.loaderContent}>
            <Loader2 className={styles.spinner} size={32} aria-hidden="true" />
            <span className={styles.loadingText}>Loading YouTube Live...</span>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className={styles.screen}>
      <PageHeader
        eyebrow="Steam Kit // Integrations"
        title="YouTube Live"
        description="Connect your YouTube channel, configure streams, and go live directly from StreamKit."
      />

      {(error || success) && (
        <div className={`${styles.notice} ${error ? styles.noticeError : styles.noticeSuccess}`} role="alert">
          <div className={styles.noticeIcon}>
            {error ? <AlertCircle size={16} /> : <Check size={16} />}
          </div>
          <span className={styles.noticeText}>{error || success}</span>
          <button
            onClick={() => { setError(""); setSuccess(""); }}
            className={styles.noticeClose}
            aria-label={error ? "Dismiss error" : "Dismiss success message"}
          >
            <X size={14} />
          </button>
        </div>
      )}

      <div className={styles.tabs} role="tablist" aria-label="YouTube Live sections">
        <button
          role="tab"
          aria-selected={activeTab === "connect"}
          aria-controls="connect-panel"
          id="connect-tab"
          className={`${styles.tab} ${activeTab === "connect" ? styles.tabActive : ""}`}
          onClick={() => setActiveTab("connect")}
        >
          <Video className={styles.tabIcon} size={16} aria-hidden="true" /> Channel Connection
        </button>
        <button
          role="tab"
          aria-selected={activeTab === "streams"}
          aria-controls="streams-panel"
          id="streams-tab"
          className={`${styles.tab} ${activeTab === "streams" ? styles.tabActive : ""}`}
          onClick={() => setActiveTab("streams")}
          disabled={!oauthConnected}
        >
          <MessageSquare className={styles.tabIcon} size={16} aria-hidden="true" /> Stream Manager
        </button>
      </div>

      {activeTab === "connect" && (
        <div id="connect-panel" role="tabpanel" aria-labelledby="connect-tab" className={styles.content}>
          {!oauthConnected ? (
            <div className={styles.connectCard}>
              <div className={styles.connectIcon}>
                <Video size={48} aria-hidden="true" />
              </div>
              <h2 className={styles.connectTitle}>Connect Your YouTube Channel</h2>
              <p className={styles.connectDesc}>
                Authorize StreamKit to manage your YouTube Live broadcasts. This enables
                creating streams, going live, and syncing chat to your overlays.
              </p>
              <ul className={styles.featureList}>
                <li><Check size={16} aria-hidden="true" /> <span className={styles.featureText}>Create and manage live broadcasts</span></li>
                <li><Check size={16} aria-hidden="true" /> <span className={styles.featureText}>Auto-connect chat overlay to live stream</span></li>
                <li><Check size={16} aria-hidden="true" /> <span className={styles.featureText}>Go live / end stream from dashboard</span></li>
                <li><Check size={16} aria-hidden="true" /> <span className={styles.featureText}>Real-time viewer count sync</span></li>
              </ul>
              <button
                className={styles.btnPrimary}
                onClick={handleOAuthConnect}
                disabled={oauthLoading}
              >
                {oauthLoading ? (
                  <>
                    <Loader2 size={16} className={styles.spinner} aria-hidden="true" />
                    Connecting...
                  </>
                ) : (
                  <>
                    <Video size={16} aria-hidden="true" />
                    Connect YouTube Account
                  </>
                )}
              </button>
            </div>
          ) : (
            <>
              <div className={styles.statusCard}>
                <div className={styles.statusHeader}>
                  <div className={styles.statusIcon}>
                    <Check size={24} aria-hidden="true" />
                  </div>
                  <div>
                    <h3 className={styles.statusTitle}>YouTube Connected</h3>
                    <p className={styles.statusSub}>Your channel is linked and ready</p>
                  </div>
                  <button
                    className={styles.btnGhost}
                    onClick={handleDisconnect}
                    disabled={oauthLoading}
                  >
                    <LogOut size={16} aria-hidden="true" /> Disconnect
                  </button>
                </div>

                {channels.length > 0 && (
                  <div className={styles.channelList}>
                    <h4 className={styles.sectionTitle}>Your Channels</h4>
                    {channels.map((channel) => (
                      <div
                        key={channel.id}
                        className={`${styles.channelCard} ${selectedChannelId === channel.id ? styles.channelSelected : ""}`}
                        onClick={() => setSelectedChannelId(channel.id)}
                        onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setSelectedChannelId(channel.id); }}}
                        tabIndex={0}
                        role="radio"
                        aria-checked={selectedChannelId === channel.id}
                        aria-label={channel.title}
                      >
                        <img
                          src={channel.thumbnail_url}
                          alt=""
                          className={styles.channelThumb}
                        />
                        <div className={styles.channelInfo}>
                          <span className={styles.channelName}>{channel.title}</span>
                          <span className={styles.channelStats}>
                            {Number(channel.subscriber_count).toLocaleString()} subscribers · {channel.video_count} videos
                          </span>
                        </div>
                        {selectedChannelId === channel.id && (
                          <Check className={styles.channelCheck} size={20} aria-hidden="true" />
                        )}
                      </div>
                    ))}
                  </div>
                )}

                <div className={styles.actionCard}>
                  <h4 className={styles.sectionTitle}>Quick Actions</h4>
                  <div className={styles.actionGrid}>
                    <button
                      className={styles.actionBtn}
                      onClick={() => setActiveTab("streams")}
                    >
                      <MessageSquare size={20} aria-hidden="true" />
                      <span>Manage Streams</span>
                    </button>
                    <button
                      className={styles.actionBtn}
                      onClick={loadChannels}
                      disabled={channelsLoading}
                    >
                      <RefreshCw size={20} aria-hidden="true" />
                      <span>Refresh Channel</span>
                    </button>
                    <a
                      href="https://studio.youtube.com"
                      target="_blank"
                      rel="noopener noreferrer"
                      className={styles.actionBtn}
                    >
                      <Globe size={20} aria-hidden="true" />
                      <span>YouTube Studio</span>
                      <ExternalLink size={14} aria-hidden="true" style={{marginTop: 'auto'}} />
                    </a>
                    <button
                      className={styles.actionBtn}
                      onClick={() => setShowStreamForm(true)}
                    >
                      <Settings size={20} aria-hidden="true" />
                      <span>New Stream Config</span>
                    </button>
                  </div>
                </div>
              </div>
            </>
          )}
        </div>
      )}

      {activeTab === "streams" && (
        <div id="streams-panel" role="tabpanel" aria-labelledby="streams-tab" className={styles.content}>
          {!oauthConnected ? (
            <div className={styles.emptyState}>
              <Video size={48} className={styles.emptyIcon} aria-hidden="true" />
              <h3>Connect YouTube First</h3>
              <p>Link your YouTube channel to manage live streams.</p>
              <button className={styles.btnPrimary} onClick={() => setActiveTab("connect")}>
                <Video size={16} aria-hidden="true" /> Connect YouTube
              </button>
            </div>
          ) : streamsLoading ? (
            <div className={styles.loader} role="status" aria-live="polite" aria-label="Loading streams">
              <div className={styles.loaderContent}>
                <Loader2 className={styles.spinner} size={32} aria-hidden="true" />
                <span className={styles.loadingText}>Loading streams...</span>
              </div>
            </div>
          ) : (
            <>
              <div className={styles.streamsHeader}>
                <h3 className={styles.streamsTitle}>Stream Configurations</h3>
                <button
                  className={styles.btnPrimary}
                  onClick={() => setShowStreamForm(true)}
                >
                  <Zap size={16} aria-hidden="true" /> New Stream
                </button>
              </div>

              {streams.length === 0 ? (
                <div className={styles.emptyState}>
                  <Settings size={48} className={styles.emptyIcon} aria-hidden="true" />
                  <h3>No Stream Configurations</h3>
                  <p>Create a stream configuration to go live on YouTube.</p>
                  <button className={styles.btnPrimary} onClick={() => setShowStreamForm(true)}>
                    <Zap size={16} aria-hidden="true" /> Create First Stream
                  </button>
                </div>
              ) : (
                <div className={styles.streamsGrid}>
                  {streams.map((stream) => (
                    <div key={stream.id} className={`${styles.streamCard} ${stream.live_status === "live" ? styles.streamCardLive : ""}`}>
                      <div className={styles.streamHeader}>
                        <div className={styles.streamIdentity}>
                          <span className={styles.streamUsername}>{stream.username}</span>
                          <span className={`${styles.badge} ${getLiveStatusBadge(stream.live_status).class}`}>
                            {getLiveStatusBadge(stream.live_status).label}
                          </span>
                        </div>
                        <div className={styles.streamActions}>
                          {stream.live_status === "live" ? (
                            <button
                              className={styles.btnDanger}
                              onClick={() => handleEndLive(stream.id)}
                              disabled={goLiveLoading === stream.id}
                            >
                              {goLiveLoading === stream.id ? (
                                <Loader2 size={14} className={styles.spinner} aria-hidden="true" />
                              ) : (
                                <>
                                  <X size={14} aria-hidden="true" /> End Stream
                                </>
                              )}
                            </button>
                          ) : (
                            <button
                              className={styles.btnPrimary}
                              onClick={() => handleGoLive(stream.id)}
                              disabled={goLiveLoading === stream.id}
                            >
                              {goLiveLoading === stream.id ? (
                                <Loader2 size={14} className={styles.spinner} aria-hidden="true" />
                              ) : (
                                <>
                                  <Play size={14} aria-hidden="true" /> Go Live
                                </>
                              )}
                            </button>
                          )}
                          <button
                            className={styles.btnGhost}
                            onClick={() => handleDeleteStream(stream.id)}
                            disabled={goLiveLoading === stream.id}
                            aria-label={`Delete stream ${stream.username}`}
                          >
                            <Trash2 size={14} aria-hidden="true" />
                          </button>
                        </div>
                      </div>

                      <div className={styles.streamDetails}>
                        <div className={styles.detailRow}>
                          <span className={styles.detailLabel}>Channel ID</span>
                          <span className={styles.detailValue}>{stream.youtube_channel_id}</span>
                        </div>
                        {stream.youtube_video_id && (
                          <div className={styles.detailRow}>
                            <span className={styles.detailLabel}>Broadcast ID</span>
                            <span className={styles.detailValue}>
                              <code>{stream.youtube_video_id}</code>
                              <a
                                href={`https://www.youtube.com/watch?v=${stream.youtube_video_id}`}
                                target="_blank"
                                rel="noopener noreferrer"
                                className={styles.detailLink}
                                aria-label={`View broadcast ${stream.youtube_video_id} on YouTube`}
                              >
                                <ExternalLink size={12} aria-hidden="true" />
                              </a>
                            </span>
                          </div>
                        )}
                        <div className={styles.detailRow}>
                          <span className={styles.detailLabel}>Viewers</span>
                          <span className={styles.detailValue}>{stream.viewer_count.toLocaleString()}</span>
                        </div>
                        <div className={styles.detailRow}>
                          <span className={styles.detailLabel}>Created</span>
                          <span className={styles.detailValue}>
                            {new Date(stream.created_at).toLocaleDateString()}
                          </span>
                        </div>
                      </div>

                      {stream.live_status === "live" && stream.youtube_video_id && (
                        <div className={styles.liveIndicator}>
                          <span className={styles.liveDot} aria-hidden="true" />
                          <span className={styles.liveIndicatorText}>LIVE ON YOUTUBE</span>
                          <a
                            href={`https://www.youtube.com/watch?v=${stream.youtube_video_id}`}
                            target="_blank"
                            rel="noopener noreferrer"
                            className={styles.viewLiveBtn}
                            aria-label={`View live stream on YouTube`}
                          >
                            <ExternalLink size={12} aria-hidden="true" /> View on YouTube
                          </a>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </>
          )}
        </div>
      )}

      {showStreamForm && (
        <div className={styles.modalOverlay} onClick={() => setShowStreamForm(false)} role="dialog" aria-modal="true" aria-labelledby="modal-title">
          <div className={styles.modal} onClick={(e) => e.stopPropagation()}>
            <div className={styles.modalHeader}>
              <h3 id="modal-title" className={styles.modalTitle}>New Stream Configuration</h3>
              <button className={styles.modalClose} onClick={() => setShowStreamForm(false)} aria-label="Close dialog">
                <X size={20} aria-hidden="true" />
              </button>
            </div>
            <form onSubmit={handleSaveStream} className={styles.modalForm}>
              <div className={styles.formGroup}>
                <label className={styles.formLabel}>Stream Name</label>
                <input
                  type="text"
                  value={streamForm.username}
                  onChange={(e) => setStreamForm({ ...streamForm, username: e.target.value })}
                  placeholder="My Gaming Stream"
                  required
                  className={styles.formInput}
                />
                <p className={styles.formHelp}>Display name for this stream configuration</p>
              </div>

              <div className={styles.formGroup}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                  <label className={styles.formLabel}>YouTube Channel ID</label>
                  <button
                    type="button"
                    className={styles.helpBtn}
                    onClick={(e) => {
                      e.preventDefault();
                      window.open('https://support.google.com/youtube/answer/3250431', '_blank', 'noopener,noreferrer');
                    }}
                    aria-label="Help: Where to find YouTube Channel ID"
                  >
                    <HelpCircle size={14} aria-hidden="true" />
                  </button>
                </div>
                <input
                  type="text"
                  value={streamForm.youtube_channel_id}
                  onChange={(e) => setStreamForm({ ...streamForm, youtube_channel_id: e.target.value })}
                  placeholder="UCxxxxxxxxxxxxxxxxxxxxxx"
                  required
                  className={styles.formInput}
                />
                <p className={styles.formHelp}>Found in YouTube Studio → Settings → Channel → Advanced Settings</p>
              </div>

              <div className={styles.formGroup}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                  <label className={styles.formLabel}>YouTube Video ID (Optional)</label>
                  <button
                    type="button"
                    className={styles.helpBtn}
                    onClick={(e) => {
                      e.preventDefault();
                      window.open('https://support.google.com/youtube/answer/7640399', '_blank', 'noopener,noreferrer');
                    }}
                    aria-label="Help: What is a YouTube Video ID"
                  >
                    <HelpCircle size={14} aria-hidden="true" />
                  </button>
                </div>
                <input
                  type="text"
                  value={streamForm.youtube_video_id}
                  onChange={(e) => setStreamForm({ ...streamForm, youtube_video_id: e.target.value })}
                  placeholder="Auto-filled when going live"
                  className={styles.formInput}
                />
                <p className={styles.formHelp}>Pre-existing stream key to bind. Leave empty to create new broadcast.</p>
              </div>

              <div className={styles.formGroup}>
                <label className={styles.formLabel}>Default Stream Title</label>
                <input
                  type="text"
                  value={streamForm.title}
                  onChange={(e) => setStreamForm({ ...streamForm, title: e.target.value })}
                  placeholder="Live Stream"
                  className={styles.formInput}
                />
              </div>

              <div className={styles.formGroup}>
                <label className={styles.formLabel}>Default Game / Category</label>
                <input
                  type="text"
                  value={streamForm.game}
                  onChange={(e) => setStreamForm({ ...streamForm, game: e.target.value })}
                  placeholder="Just Chatting"
                  className={styles.formInput}
                />
              </div>

              <div className={styles.modalActions}>
                <button
                  type="button"
                  className={styles.btnSecondary}
                  onClick={() => setShowStreamForm(false)}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className={styles.btnPrimary}
                  disabled={!streamForm.username || !streamForm.youtube_channel_id}
                >
                  Save Configuration
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}