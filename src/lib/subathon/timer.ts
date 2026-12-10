export type SubathonSnapshot = {
  remaining_seconds: number;
  is_paused: boolean;
  ends_at: string | null;
};

export const DEFAULT_KHR_PER_USD = 4000;

export function subathonSecondsLeft(
  snapshot: SubathonSnapshot,
  now = Date.now(),
): number {
  const remaining = Math.max(0, Number(snapshot.remaining_seconds) || 0);
  if (snapshot.is_paused || !snapshot.ends_at) return remaining;

  const end = Date.parse(snapshot.ends_at);
  if (!Number.isFinite(end)) return remaining;
  return Math.max(0, Math.ceil((end - now) / 1000));
}

export function donationSeconds(
  amount: number,
  currency: "USD" | "KHR",
  minutesPerDollar: number,
  khrPerUsd = DEFAULT_KHR_PER_USD,
): number {
  if (!Number.isFinite(amount) || amount <= 0) return 0;
  if (!Number.isFinite(minutesPerDollar) || minutesPerDollar <= 0) return 0;
  if (!Number.isFinite(khrPerUsd) || khrPerUsd <= 0) return 0;

  const amountUsd = currency === "KHR" ? amount / khrPerUsd : amount;
  return Math.max(0, Math.floor(amountUsd * minutesPerDollar * 60));
}
