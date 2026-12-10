import { NextResponse } from "next/server";
import { publishOverlayEvent } from "@/app/api/events/route";

type JsonRecord = Record<string, unknown>;

export const REDEEM_TRIGGER_EVENT = "redeem_trigger";

export const SPEND_CLAIM_ALLOWLIST = [
  "claim_id",
  "redeem_id",
  "title",
  "type",
  "cost",
  "config",
  "input_text",
  "status",
  "new_balance",
] as const;

const HEX_COLOR_PATTERN = /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const CONTROL_CHARACTER_PATTERN = /[\u0000-\u001F\u007F-\u009F]/;
const MAX_COLOR_LENGTH = 32;
const MAX_ICON_LENGTH = 32;

const CSS_NAMED_COLORS = new Set([
  "aqua",
  "black",
  "blue",
  "fuchsia",
  "gray",
  "green",
  "grey",
  "lime",
  "maroon",
  "navy",
  "olive",
  "orange",
  "pink",
  "purple",
  "red",
  "silver",
  "teal",
  "white",
  "yellow",
]);

function isPlainObject(value: unknown): value is JsonRecord {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function sanitizeBorderColor(value: unknown): string | null {
  if (
    typeof value !== "string" ||
    value.length > MAX_COLOR_LENGTH ||
    CONTROL_CHARACTER_PATTERN.test(value)
  ) {
    return null;
  }
  return HEX_COLOR_PATTERN.test(value) || CSS_NAMED_COLORS.has(value.toLowerCase())
    ? value
    : null;
}

function sanitizeIcon(value: unknown): string | null {
  if (
    typeof value !== "string" ||
    value.length > MAX_ICON_LENGTH ||
    CONTROL_CHARACTER_PATTERN.test(value)
  ) {
    return null;
  }
  return value;
}

function sanitizeClaimConfig(value: unknown): JsonRecord | null {
  if (!isPlainObject(value)) {
    return null;
  }
  const config: JsonRecord = {};
  if (Object.prototype.hasOwnProperty.call(value, "display_duration")) {
    const displayDuration = value.display_duration;
    if (typeof displayDuration === "number" && Number.isFinite(displayDuration)) {
      config.display_duration = displayDuration;
    }
  }
  if (Object.prototype.hasOwnProperty.call(value, "border_color")) {
    const borderColor = sanitizeBorderColor(value.border_color);
    if (borderColor !== null) {
      config.border_color = borderColor;
    }
  }
  if (Object.prototype.hasOwnProperty.call(value, "icon")) {
    const icon = sanitizeIcon(value.icon);
    if (icon !== null) {
      config.icon = icon;
    }
  }
  return config;
}

function cloneJsonValue(value: unknown): unknown {
  if (value === null || typeof value === "string" || typeof value === "boolean") {
    return value;
  }
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : null;
  }
  if (Array.isArray(value)) {
    return value.map(cloneJsonValue);
  }
  if (value && typeof value === "object") {
    const cloned: JsonRecord = {};
    for (const [key, item] of Object.entries(value)) {
      if (Object.prototype.hasOwnProperty.call(value, key)) {
        cloned[key] = cloneJsonValue(item);
      }
    }
    return cloned;
  }
  return null;
}

export function sanitizeSpendClaim(data: unknown): JsonRecord | null {
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    return null;
  }

  const raw = data as JsonRecord;
  const claim: JsonRecord = {};
  for (const field of SPEND_CLAIM_ALLOWLIST) {
    if (!Object.prototype.hasOwnProperty.call(raw, field)) {
      continue;
    }
    if (field === "config") {
      const config = sanitizeClaimConfig(raw.config);
      if (config !== null) {
        claim.config = config;
      }
      continue;
    }
    claim[field] = cloneJsonValue(raw[field]);
  }
  if (Object.keys(claim).length === 0) {
    return null;
  }
  return claim;
}

export function publishSpendEvent(
  creatorId: string,
  claim: JsonRecord
): unknown {
  try {
    publishOverlayEvent(creatorId, REDEEM_TRIGGER_EVENT, { claim });
    return null;
  } catch (error) {
    return error;
  }
}

export function spendSuccessResponse(claim: JsonRecord) {
  return NextResponse.json({
    claim,
    event_type: REDEEM_TRIGGER_EVENT,
  });
}
