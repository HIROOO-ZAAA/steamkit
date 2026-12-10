export const MAX_DONATION_VOICE_REQUEST_BYTES = 2 * 1024 * 1024;

export function isDeclaredDonationVoiceBodyTooLarge(
  contentLength: string | null,
): boolean {
  if (contentLength === null) return false;
  if (!/^\d+$/.test(contentLength)) return true;

  const length = Number(contentLength);
  return (
    !Number.isSafeInteger(length) ||
    length > MAX_DONATION_VOICE_REQUEST_BYTES
  );
}
