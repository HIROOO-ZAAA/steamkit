"use client";

import { useState, useEffect, use } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { QRCodeSVG } from "qrcode.react";
import { Award, Heart, Medal, Trophy } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { getPublicSupportersState } from "@/lib/public-supporters-state";
import type { Profile, TipSettings, Tip } from "@/lib/types";
import {
  Button,
  Card,
  CardHeader,
  CardContent,
  CardTitle,
  FormField,
  Input,
  Textarea,
  RadioGroup,
  Tabs,
  Skeleton,
  ToastProvider,
  Table,
  SteamKitMark,
} from "@/components/ui";
import styles from "./creator.module.css";

interface PaymentIntent {
  paymentId: string;
  qrString: string;
  recipientName: string;
  expiresAt: string;
  status: "pending";
}

type PaymentState =
  | "pending"
  | "successful"
  | "failed"
  | "expired"
  | "review_required";

interface PaymentStatusResponse {
  status: PaymentState;
  donation?: Tip;
  retryAfterSeconds?: number;
  error?: string;
}

type PublicSupporterTip = Pick<Tip, "id" | "tipper_name" | "amount" | "currency">;

export default function PublicCreatorPage({
  params,
}: {
  params: Promise<{ username: string }>;
}) {
  const { username } = use(params);
  const [profile, setProfile] = useState<Pick<
    Profile,
    | "id"
    | "username"
    | "display_name"
    | "avatar_url"
    | "banner_url"
    | "bio"
    | "stream_title"
  > | null>(null);
  const [tipSettings, setTipSettings] = useState<TipSettings | null>(null);
  const [recentTips, setRecentTips] = useState<PublicSupporterTip[]>([]);
  const [supportersUnavailable, setSupportersUnavailable] = useState(false);
  const [loading, setLoading] = useState(true);
  const [activeTab, setActiveTab] = useState<"tip" | "leaderboard">("tip");

  const [tipperName, setTipperName] = useState("");
  const [amount, setAmount] = useState<string>("5");
  const [currency, setCurrency] = useState("USD");
  const [message, setMessage] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [paymentIntent, setPaymentIntent] = useState<PaymentIntent | null>(
    null,
  );
  const [paymentState, setPaymentState] = useState<PaymentState | null>(null);
  const [paymentPollError, setPaymentPollError] = useState("");

  const router = useRouter();
  const supabase = createClient();

  useEffect(() => {
    async function loadCreatorData() {
      // Fetch creator profile by username
      const { data: profData } = await supabase
        .from("profiles")
        .select(
          "id, username, display_name, avatar_url, banner_url, bio, stream_title",
        )
        .eq("username", username.toLowerCase())
        .single();

      if (!profData) {
        setLoading(false);
        return;
      }

      setProfile(profData);

      // Fetch tip settings
      const { data: settingsData } = await supabase
        .from("tip_settings")
        .select("*")
        .eq("user_id", profData.id)
        .single();

      if (settingsData) {
        setTipSettings(settingsData);
        setCurrency(settingsData.currency || "USD");
        if (
          settingsData.suggested_amounts &&
          settingsData.suggested_amounts.length > 0
        ) {
          const firstPreset = settingsData.suggested_amounts.find(
            (value: number) => Number(value) > 0,
          );
          if (firstPreset !== undefined) setAmount(String(firstPreset));
        }
      }

      // The public page gets only successful supporter names and amounts from
      // a username-scoped RPC; private donor messages never leave the DB.
      const { data: tipsData, error: supportersError } = await supabase.rpc(
        "streamkit_get_public_creator_supporters",
        { p_username: username.toLowerCase(), p_limit: 10 },
      );

      if (supportersError) {
        setSupportersUnavailable(true);
      } else if (tipsData) {
        setSupportersUnavailable(false);
        setRecentTips(tipsData as PublicSupporterTip[]);
      }

      setLoading(false);
    }

    loadCreatorData();
  }, [supabase, username]);

  const paymentId = paymentIntent?.paymentId ?? null;

  useEffect(() => {
    if (!paymentId || paymentState !== "pending") return;

    let cancelled = false;
    let timer: number | undefined;

    async function checkPayment() {
      try {
        const response = await fetch(`/api/payments/${paymentId}/status`, {
          cache: "no-store",
        });
        const result = (await response.json()) as PaymentStatusResponse;
        if (!response.ok && response.status !== 429) {
          throw new Error(result.error || "Unable to check payment status.");
        }
        if (cancelled) return;

        setPaymentPollError("");
        if (result.status === "successful") {
          setPaymentState("successful");
          if (result.donation) {
            setRecentTips((current) =>
              [
                {
                  id: result.donation!.id,
                  tipper_name: result.donation!.tipper_name,
                  amount: result.donation!.amount,
                  currency: result.donation!.currency,
                },
                ...current.filter((tip) => tip.id !== result.donation!.id),
              ].slice(0, 10),
            );
          }
          return;
        }

        if (result.status !== "pending") {
          setPaymentState(result.status);
          return;
        }

        timer = window.setTimeout(
          checkPayment,
          Math.max(3000, (result.retryAfterSeconds || 5) * 1000),
        );
      } catch (pollingError) {
        if (cancelled) return;
        setPaymentPollError(
          pollingError instanceof Error
            ? pollingError.message
            : "Payment verification is temporarily unavailable.",
        );
        timer = window.setTimeout(checkPayment, 10000);
      }
    }

    void checkPayment();
    return () => {
      cancelled = true;
      if (timer) window.clearTimeout(timer);
    };
  }, [paymentId, paymentState]);

  async function handleSendTip(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    setError("");
    setPaymentPollError("");

    try {
      if (!profile) throw new Error("Creator not found");

      const parsedAmount = parseFloat(amount);
      const minAmount = tipSettings?.min_tip_amount || 1.0;

      if (isNaN(parsedAmount) || parsedAmount < minAmount) {
        throw new Error(
          `Minimum tip amount is ${currency === "KHR" ? "៛" : "$"}${minAmount}`,
        );
      }

      if (currency === "KHR" && !Number.isInteger(parsedAmount)) {
        throw new Error("KHR amounts must be whole numbers.");
      }

      const response = await fetch("/api/payments/khqr", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          username,
          donorName: tipperName,
          amount: parsedAmount,
          currency,
          message,
          paymentMethod: "bakong",
        }),
      });
      const result = await response.json();
      if (!response.ok)
        throw new Error(result.error || "Unable to start payment.");

      setPaymentIntent(result as PaymentIntent);
      setPaymentState("pending");
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Failed to send tip");
    } finally {
      setSubmitting(false);
    }
  }

  if (loading) {
    return (
      <ToastProvider>
        <div style={{ minHeight: "100vh", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: "1.5rem", textAlign: "center", padding: "2rem" }}>
          <Skeleton variant="circular" width={48} height={48} />
          <Skeleton variant="text" width={200} />
        </div>
      </ToastProvider>
    );
  }

  if (!profile) {
    return (
      <ToastProvider>
        <div style={{ minHeight: "100vh", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: "1.5rem", textAlign: "center", padding: "2rem" }}>
          <Card className="card" style={{ maxWidth: 400, textAlign: "center" }}>
            <CardContent style={{ padding: "2rem" }}>
              <h1 style={{ marginBottom: "0.5rem" }}>Creator Not Found</h1>
              <p style={{ color: "var(--text-secondary)", marginBottom: "1.5rem" }}>
                No creator profile registered under @{username}.
              </p>
              <Button onClick={() => router.push("/")}>Back to Kit Steam</Button>
            </CardContent>
          </Card>
        </div>
      </ToastProvider>
    );
  }

  const suggestedAmounts = (tipSettings?.suggested_amounts ?? [2, 5, 10, 25]).filter(
    (value) => Number(value) > 0,
  );

  const presetOptions = suggestedAmounts.map((preset) => ({
    value: preset.toString(),
    label: currency === "KHR" ? `៛${preset}` : `$${preset}`,
  }));

  const handlePresetChange = (value: string) => {
    setAmount(value);
  };

  return (
    <ToastProvider position="bottom-right">
      <div className={styles.page}>
        <div className={styles.bgGlow} />

        {/* Header Bar */}
        <header className={styles.header}>
          <div className="container">
            <div className={styles.headerInner}>
              <Link href="/" className={styles.logo}>
                <SteamKitMark size={30} />
                <span className="text-gradient">Nexus</span>
              </Link>
              <Button variant="ghost" size="sm" asChild>
                <Link href="/auth">Creator Login ↗</Link>
              </Button>
            </div>
          </div>
        </header>

        <main
          className="container"
          style={{ padding: "3rem 1.5rem", position: "relative", zIndex: 2 }}
        >
          <div className={styles.wrapper}>
            {/* Creator Profile Header */}
            <Card glow className={styles.profileCard}>
              <CardContent style={{ display: "flex", flexDirection: "column", alignItems: "center", textAlign: "center", gap: "0.5rem" }}>
                <div
                  className={styles.avatar}
                  style={{
                    width: 80,
                    height: 80,
                    borderRadius: "50%",
                    background: "var(--bg-elevated)",
                    border: "1px solid var(--border-default)",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    fontWeight: 800,
                    fontSize: "2.25rem",
                    color: "var(--text-primary)",
                    marginBottom: "0.5rem",
                  }}
                >
                  {(profile.display_name || profile.username || "C")
                    .charAt(0)
                    .toUpperCase()}
                </div>
                <CardTitle className={styles.displayName} style={{ fontSize: "1.6rem !important" }}>
                  {profile.display_name || profile.username}
                </CardTitle>
                <span className={styles.handle} style={{ fontFamily: "monospace", fontSize: "0.9rem", color: "var(--text-secondary)" }}>
                  @{profile.username}
                </span>
                <p className={styles.streamTitle} style={{ fontSize: "0.95rem", color: "var(--text-primary)", fontWeight: 600, marginTop: "0.25rem" }}>
                  {profile.stream_title}
                </p>
                {profile.bio && (
                  <p className={styles.bio} style={{ fontSize: "0.875rem", color: "var(--text-secondary)", lineHeight: 1.6 }}>
                    {profile.bio}
                  </p>
                )}
              </CardContent>
            </Card>

            {/* Tab Nav: Tipping vs Leaderboard */}
            <Tabs
              tabs={[
                { value: "tip", label: "Send Tip", icon: <Heart size={16} strokeWidth={1.8} aria-hidden="true" /> },
                { value: "leaderboard", label: "Top Supporters", icon: <Trophy size={16} strokeWidth={1.8} aria-hidden="true" /> },
              ]}
              value={activeTab}
              onChange={(value: string) => setActiveTab(value as "tip" | "leaderboard")}
              variant="enclosed"
              className={styles.tabNav}
            />

            {activeTab === "tip" ? (
              /* Viewer Tipping Form */
              <Card glow className={styles.tipCard}>
                <CardHeader className={styles.formHeader}>
                  <CardTitle style={{ display: "flex", alignItems: "center", gap: "0.5rem", fontSize: "1.35rem !important" }}>
                    <Heart size={19} strokeWidth={1.8} aria-hidden="true" />
                    Send a Tip & Livestream Alert
                  </CardTitle>
                  <p style={{ fontSize: "0.85rem", color: "var(--text-secondary)" }}>
                    After Bakong verifies your payment, an alert can appear on stream.
                  </p>
                </CardHeader>

                <CardContent>
                  <form onSubmit={handleSendTip} className={styles.form}>
                    {!paymentIntent && (
                      <Card className={styles.paymentNotice} style={{ background: "var(--bg-elevated)", border: "1px solid var(--border-default)", borderRadius: "8px", padding: "12px 14px" }}>
                        <div style={{ display: "grid", gap: "4px" }}>
                          <strong style={{ color: "var(--text-primary)", fontFamily: '"Rajdhani", sans-serif', fontSize: "16px" }}>
                            Bakong KHQR
                          </strong>
                          <p style={{ color: "var(--text-secondary)", fontSize: "12px", lineHeight: 1.5, margin: 0 }}>
                            Payment is confirmed by Bakong before a stream alert is created. Funds go to the configured Kit Steam account; creator payouts are not automated yet.
                          </p>
                        </div>
                      </Card>
                    )}

                    {paymentIntent ? (
                      <div className={styles.paymentStage} style={{ display: "grid", justifyItems: "center", gap: "12px", padding: "18px 0 4px", textAlign: "center" }}>
                        {paymentState === "successful" ? (
                          <div style={{ background: "rgba(16, 185, 129, 0.1)", border: "1px solid var(--brand-primary)", borderRadius: "8px", padding: "12px 16px", color: "var(--brand-primary)" }} role="status">
                            {tipSettings?.custom_thank_you ||
                              "Payment confirmed. Your support is on its way to the stream."}
                          </div>
                        ) : paymentState === "expired" ? (
                          <div style={{ background: "rgba(239, 68, 68, 0.1)", border: "1px solid #ef4444", borderRadius: "8px", padding: "12px 16px", color: "#ef4444" }} role="alert">
                            This QR code expired. Start again to create a new payment request.
                          </div>
                        ) : paymentState === "failed" ? (
                          <div style={{ background: "rgba(239, 68, 68, 0.1)", border: "1px solid #ef4444", borderRadius: "8px", padding: "12px 16px", color: "#ef4444" }} role="alert">
                            Bakong reported that this payment failed. No tip was recorded.
                          </div>
                        ) : paymentState === "review_required" ? (
                          <div style={{ background: "rgba(239, 68, 68, 0.1)", border: "1px solid #ef4444", borderRadius: "8px", padding: "12px 16px", color: "#ef4444" }} role="alert">
                            The payment details could not be matched safely. No tip was recorded; contact support before retrying.
                          </div>
                        ) : (
                          <>
                            <div className={styles.qrFrame} style={{ display: "grid", placeItems: "center", padding: "12px", border: "1px solid var(--border-default)", borderRadius: "8px", background: "#fff" }}>
                              <QRCodeSVG
                                value={paymentIntent.qrString}
                                size={220}
                                level="M"
                              />
                            </div>
                            <strong style={{ color: "var(--text-primary)" }}>
                              Scan to pay {amount} {currency}
                            </strong>
                            <span style={{ color: "var(--text-secondary)", fontSize: "14px" }}>
                              Pay to {paymentIntent.recipientName}
                            </span>
                            <span className={styles.pendingStatus} role="status" style={{ display: "inline-flex", alignItems: "center", gap: "8px", color: "var(--text-secondary)", fontSize: "13px" }}>
                              <span
                                aria-hidden="true"
                                style={{ width: 7, height: 7, borderRadius: "50%", background: "var(--brand-primary)", animation: "pulse 1.5s infinite" }}
                              />
                              Waiting for Bakong verification
                            </span>
                            <p className={styles.paymentExpiry} style={{ color: "var(--text-secondary)", fontSize: "12px", lineHeight: 1.5, margin: 0 }}>
                              QR expires at{" "}
                              {new Date(paymentIntent.expiresAt).toLocaleTimeString()}
                              .
                            </p>
                            {paymentPollError && (
                              <p className={styles.pollError} role="status" style={{ color: "#fca5a5", fontSize: "12px", lineHeight: 1.5, margin: 0 }}>
                                {paymentPollError} Retrying automatically.
                              </p>
                            )}
                          </>
                        )}
                        <Button variant="secondary" onClick={() => {
                          setPaymentIntent(null);
                          setPaymentState(null);
                          setPaymentPollError("");
                        }}>
                          {paymentState === "successful" ? "Send another tip" : "Cancel / change details"}
                        </Button>
                      </div>
                    ) : (
                      <>
                        <FormField
                          label="Your Name / Handle"
                          required
                          error={error && error.includes("name") ? error : undefined}
                        >
                          <Input
                            id="tipper-name"
                            type="text"
                            value={tipperName}
                            onChange={(e) => setTipperName(e.target.value)}
                            disabled={submitting}
                            placeholder="e.g. GamerFan42 or Anonymous"
                          />
                        </FormField>

                        <FormField label={`Select Tip Amount (${currency})`}>
                          <RadioGroup
                            options={presetOptions}
                            value={amount}
                            onChange={handlePresetChange}
                            className={styles.presetGrid}
                          />
                        </FormField>

                        <FormField label={`Custom Amount (${currency})`} required>
                          <Input
                            id="custom-amount"
                            type="number"
                            step="0.50"
                            value={amount}
                            onChange={(e) => setAmount(e.target.value)}
                            disabled={submitting}
                            required
                          />
                        </FormField>

                        <FormField label="Message for Streamer (Read via Khmer TTS)">
                          <Textarea
                            id="message"
                            placeholder="Type your message to appear on stream... (e.g. ជោគជ័យក្នុងការផ្សាយបន្តផ្ទាល់!)"
                            value={message}
                            onChange={(e) => setMessage(e.target.value)}
                            rows={3}
                            maxLength={250}
                            disabled={submitting}
                          />
                          <div style={{ fontSize: "0.75rem", color: "var(--text-muted)", textAlign: "right", marginTop: "0.25rem" }}>
                            {message.length} / 250 characters
                          </div>
                        </FormField>

                        {error && (
                          <div style={{ background: "rgba(239, 68, 68, 0.1)", border: "1px solid #ef4444", borderRadius: "8px", padding: "12px 16px", color: "#ef4444" }} role="alert">
                            {error}
                          </div>
                        )}

                        <Button
                          type="submit"
                          variant="primary"
                          size="lg"
                          style={{ width: "100%" }}
                          disabled={submitting}
                          id="send-tip-btn"
                        >
                          {submitting
                            ? "Creating payment request..."
                            : `Generate Bakong QR (${currency === "KHR" ? "៛" : "$"}${amount || "0"})`}
                        </Button>
                      </>
                    )}
                  </form>
                </CardContent>
              </Card>
            ) : (
              /* Leaderboard Tab */
              <Card className={styles.leaderboardCard}>
                <CardHeader className={styles.leaderboardHeader}>
                  <CardTitle style={{ display: "flex", alignItems: "center", gap: "0.5rem", fontSize: "1.35rem !important" }}>
                    <Trophy size={19} strokeWidth={1.8} aria-hidden="true" />
                    Top Supporter Leaderboard
                  </CardTitle>
                  <p style={{ fontSize: "0.85rem", color: "var(--text-secondary)" }}>
                    Hall of fame for supporters of @{profile.username}
                  </p>
                </CardHeader>

                <CardContent>
                  {getPublicSupportersState(supportersUnavailable, recentTips.length) !== "ready" ? (
                    <div className={styles.emptyLeaderboard} style={{ padding: "3rem 1rem", textAlign: "center", display: "flex", flexDirection: "column", alignItems: "center", gap: "0.5rem", color: "var(--text-muted)" }}>
                      <Trophy size={22} strokeWidth={1.8} aria-hidden="true" style={{ fontSize: "3rem" }} />
                      <p>
                        {supportersUnavailable
                          ? "Top supporters are temporarily unavailable. Please try again later."
                          : "No tips recorded yet. Be the first top supporter!"}
                      </p>
                    </div>
                  ) : (
                    <Table<{ rank: React.ReactNode; name: React.ReactNode; amount: React.ReactNode }>
                      columns={[
                        { key: "rank", header: "Rank", width: "60px", render: (row) => row.rank },
                        { key: "name", header: "Supporter", render: (row) => row.name },
                        { key: "amount", header: "Amount", width: "120px", align: "right", render: (row) => row.amount },
                      ]}
                      data={recentTips.map((tip, idx) => ({
                        rank: idx === 0 ? <Trophy size={17} strokeWidth={1.8} aria-hidden="true" /> : idx === 1 ? <Award size={17} strokeWidth={1.8} aria-hidden="true" /> : idx === 2 ? <Medal size={17} strokeWidth={1.8} aria-hidden="true" /> : `#${idx + 1}`,
                        name: <strong>{tip.tipper_name}</strong>,
                        amount: tip.currency === "KHR" ? `៛${tip.amount.toLocaleString()}` : `$${tip.amount.toFixed(2)}`,
                      }))}
                      keyExtractor={(row) => String(row.rank)}
                    />
                  )}
                </CardContent>
              </Card>
            )}
          </div>
        </main>
      </div>
    </ToastProvider>
  );
}
