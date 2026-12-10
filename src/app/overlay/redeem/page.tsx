'use client';

import { use, useEffect, useState } from 'react';

type ConnectionState = 'connecting' | 'connected' | 'disconnected' | 'missing_token';
type ConnectionSnapshot = { token: string; state: ConnectionState };

interface RedeemOverlayProps {
  searchParams: Promise<{ token?: string }>;
}

interface RedeemTrigger {
  claim_id: string;
  redeem_id: string;
  title: string;
  type: 'text' | 'voice' | 'jumpscare' | 'custom';
  cost: number;
  config: Record<string, unknown>;
  input_text?: string;
  input_data?: Record<string, unknown>;
  status: string;
  new_balance: number;
  timestamp: number;
}

type RedeemTimer = ReturnType<typeof setTimeout>;

const EXIT_ANIMATION_DURATION_MS = 500;
const EXIT_ANIMATION_REMOVAL_BUFFER_MS = 50;
const MIN_DISPLAY_DURATION_MS = 1000;
const DEFAULT_DISPLAY_DURATION_MS = 10000;

function getEffectiveDisplayDuration(config: Record<string, unknown> | undefined) {
  const value = config?.display_duration;
  if (typeof value !== 'number' || !Number.isFinite(value)) return DEFAULT_DISPLAY_DURATION_MS;
  return Math.max(value, MIN_DISPLAY_DURATION_MS);
}

function getExitAnimationDelay(config: Record<string, unknown> | undefined) {
  return getEffectiveDisplayDuration(config) - EXIT_ANIMATION_DURATION_MS;
}

function getTrackerRemovalDelay(config: Record<string, unknown> | undefined) {
  return getEffectiveDisplayDuration(config) + EXIT_ANIMATION_REMOVAL_BUFFER_MS;
}

function createRedeemEventTracker(
  schedule: (callback: () => void, delay: number) => RedeemTimer,
  cancel: (timer: RedeemTimer) => void,
  onAdd: (trigger: RedeemTrigger) => void,
  onRemove: (claimId: string) => void,
) {
  const activeClaimIds = new Set<string>();
  const removalTimers = new Map<string, RedeemTimer>();

  return {
    receive(claim: unknown) {
      if (!claim || typeof claim !== 'object') return false;
      const redeemClaim = claim as RedeemTrigger;
      const claimId = redeemClaim.claim_id;
      if (typeof claimId !== 'string' || !claimId) return false;
      if (activeClaimIds.has(claimId) || removalTimers.has(claimId)) return false;

      activeClaimIds.add(claimId);
      const timer = schedule(() => {
        removalTimers.delete(claimId);
        activeClaimIds.delete(claimId);
        onRemove(claimId);
      }, getTrackerRemovalDelay(redeemClaim.config));
      removalTimers.set(claimId, timer);
      onAdd(redeemClaim);
      return true;
    },
    clear() {
      for (const timer of removalTimers.values()) {
        cancel(timer);
      }
      removalTimers.clear();
      activeClaimIds.clear();
    },
    get activeCount() {
      return activeClaimIds.size;
    },
    get timerCount() {
      return removalTimers.size;
    },
  };
}

export default function RedeemOverlay({ searchParams }: RedeemOverlayProps) {
  const { token = '' } = use(searchParams);
  const [triggers, setTriggers] = useState<RedeemTrigger[]>([]);
  const [connection, setConnection] = useState<ConnectionSnapshot>({
    token,
    state: token ? 'connecting' : 'missing_token',
  });
  const connectionState: ConnectionState =
    connection.token === token ? connection.state : token ? 'connecting' : 'missing_token';

  useEffect(() => {
    if (!token) return;

    // Connect to SSE for real-time redeem triggers
    const sseUrl = `/api/events?filter=redeem_trigger&token=${encodeURIComponent(token)}`;
    const eventSource = new EventSource(sseUrl);
    const tracker = createRedeemEventTracker(
      (callback, delay) => setTimeout(callback, delay),
      (timer) => clearTimeout(timer),
      (trigger) => setTriggers((prev) => [...prev, trigger]),
      (claimId) => setTriggers((prev) => prev.filter((t) => t.claim_id !== claimId)),
    );

    eventSource.onopen = () => {
      setConnection({ token, state: 'connected' });
    };

    eventSource.onerror = () => {
      setConnection({ token, state: 'disconnected' });
    };

    eventSource.addEventListener('redeem_trigger', (event) => {
      try {
        tracker.receive(JSON.parse(event.data).claim);
      } catch {
        // Ignore parse errors
      }
    });

    return () => {
      eventSource.close();
      tracker.clear();
      setTriggers([]);
    };
  }, [token]);

  return (
    <div className="fixed inset-0 pointer-events-none z-50 overflow-hidden">
      {triggers.map((trigger) => (
        <RedeemTriggerWidget key={trigger.claim_id} trigger={trigger} />
      ))}
      <div className="fixed bottom-2 right-2 text-xs text-gray-400 bg-black/50 px-2 py-1 rounded">
        {connectionState === 'connected'
          ? '🟢 Live'
          : connectionState === 'missing_token'
            ? 'Token missing'
            : connectionState === 'connecting'
              ? 'Connecting...'
              : '🔴 Reconnecting...'}
      </div>
      {connectionState === 'missing_token' && (
        <div className="fixed bottom-10 right-2 max-w-sm text-xs text-white bg-black/80 px-3 py-2 rounded">
          Overlay token missing. Copy the authenticated Browser Source URL from the dashboard.
        </div>
      )}
    </div>
  );
}

function RedeemTriggerWidget({ trigger }: { trigger: RedeemTrigger }) {
  const baseStyles: React.CSSProperties = {
    position: 'fixed',
    bottom: '100px',
    left: '50%',
    transform: 'translateX(-50%)',
    zIndex: 9999,
    maxWidth: '90vw',
    pointerEvents: 'auto',
  };

  const typeStyles: Record<string, React.CSSProperties> = {
    text: {
      background: 'linear-gradient(135deg, #667eea 0%, #764ba2 100%)',
      color: 'white',
      padding: '20px 40px',
      borderRadius: '16px',
      fontSize: '24px',
      fontWeight: 600,
      boxShadow: '0 10px 40px rgba(102, 126, 234, 0.4)',
      textAlign: 'center',
    },
    voice: {
      background: 'linear-gradient(135deg, #f093fb 0%, #f5576c 100%)',
      color: 'white',
      padding: '20px 40px',
      borderRadius: '16px',
      fontSize: '24px',
      fontWeight: 600,
      boxShadow: '0 10px 40px rgba(240, 147, 251, 0.4)',
      textAlign: 'center',
    },
    jumpscare: {
      background: 'linear-gradient(135deg, #ff6b6b 0%, #ee5a24 100%)',
      color: 'white',
      padding: '30px 50px',
      borderRadius: '20px',
      fontSize: '32px',
      fontWeight: 700,
      boxShadow: '0 20px 60px rgba(255, 107, 107, 0.6)',
      textAlign: 'center',
      textTransform: 'uppercase',
      letterSpacing: '2px',
    },
    custom: {
      background: 'rgba(0, 0, 0, 0.85)',
      color: 'white',
      padding: '20px 40px',
      borderRadius: '16px',
      fontSize: '20px',
      boxShadow: '0 10px 40px rgba(0, 0, 0, 0.5)',
      border: '2px solid',
      borderColor: (trigger.config?.border_color as string) ?? '#00ff88',
      textAlign: 'center',
    },
  };

  const exitDelay = getExitAnimationDelay(trigger.config);

  const animationStyles: Record<string, React.CSSProperties> = {
    'animate-in': {
      animation: 'slideUpFadeIn 0.5s cubic-bezier(0.16, 1, 0.3, 1)',
    },
    'animate-out': {
      animation: 'slideDownFadeOut 0.5s cubic-bezier(0.16, 1, 0.3, 1)',
    },
  };

  const animationStyle: React.CSSProperties = {
    animation: `${animationStyles['animate-in'].animation}, ${animationStyles['animate-out'].animation} ${exitDelay}ms forwards`,
  };

  const style = {
    ...baseStyles,
    ...typeStyles[trigger.type],
    ...animationStyle,
  } as React.CSSProperties;

  const customIcon = String(trigger.config?.icon ?? '✨');

  return (
    <div style={style} className="animate-in">
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '12px' }}>
        {trigger.type === 'jumpscare' && (
          <span style={{ fontSize: '40px', animation: 'shake 0.5s infinite' }}>⚡</span>
        )}
        {trigger.type === 'voice' && <span style={{ fontSize: '28px' }}>🎤</span>}
        {trigger.type === 'text' && <span style={{ fontSize: '28px' }}>💬</span>}
        {trigger.type === 'custom' && (
          <span style={{ fontSize: '28px' }}>
            {customIcon}
          </span>
        )}
        <div style={{ textAlign: 'left' }}>
          <div style={{ fontWeight: 700, marginBottom: '4px' }}>
            {trigger.title}
          </div>
          {trigger.input_text && (
            <div style={{ opacity: 0.9, fontSize: '16px', fontWeight: 400 }}>
              &quot;{trigger.input_text}&quot;
            </div>
          )}
          <div style={{ opacity: 0.7, fontSize: '12px', marginTop: '8px' }}>
            {trigger.cost} pts · Balance: {trigger.new_balance}
          </div>
        </div>
      </div>
      <style jsx>{`
        @keyframes slideUpFadeIn {
          from {
            opacity: 0;
            transform: translateX(-50%) translateY(30px) scale(0.9);
          }
          to {
            opacity: 1;
            transform: translateX(-50%) translateY(0) scale(1);
          }
        }
        @keyframes slideDownFadeOut {
          from {
            opacity: 1;
            transform: translateX(-50%) translateY(0) scale(1);
          }
          to {
            opacity: 0;
            transform: translateX(-50%) translateY(-20px) scale(0.9);
          }
        }
        @keyframes shake {
          0%, 100% { transform: translateX(0); }
          25% { transform: translateX(-5px); }
          75% { transform: translateX(5px); }
        }
      `}</style>
    </div>
  );
}