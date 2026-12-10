import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";

type JsonRecord = Record<string, unknown>;
type ErrorResult = { ok: false; response: Response };
type OkResult<T> = { ok: true; value: T };

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const VIEWER_FORBIDDEN_AUTHORITY_FIELDS = [
  "creator_id",
  "subscriber_id",
  "creatorId",
  "subscriberId",
  "token",
  "overlay_token",
  "overlayToken",
] as const;

export const CREATOR_FORBIDDEN_AUTHORITY_FIELDS = [
  "creator_id",
  "creatorId",
  "token",
  "overlay_token",
  "overlayToken",
] as const;

export type ViewerAction = {
  redeemId: string;
  inputText: string | null;
  inputData: JsonRecord | null;
};

export type CreatorAction = ViewerAction & {
  subscriberId: string;
};

export type ViewerSpendInput = ViewerAction & {
  viewerId: string;
};

export type CreatorSpendInput = CreatorAction & {
  creatorId: string;
};

type AuthorizedSpend = {
  creatorId: string;
  subscriberId: string;
};

type RedeemRow = {
  creatorId: string;
  status: string;
};

type SpendRpcInput = AuthorizedSpend & {
  redeemId: string;
  inputText: string | null;
  inputData: JsonRecord | null;
};

const BUSINESS_ERRORS = new Map<string, { status: number; error: string }>([
  ["Redeem not found", { status: 404, error: "Redeem not found." }],
  ["Redeem not active", { status: 409, error: "Redeem is not active." }],
  ["Unauthorized creator for redeem", { status: 403, error: "Creator does not own this redeem." }],
  ["Subscriber points account does not belong to creator", { status: 403, error: "Subscriber points account is invalid for this creator." }],
  ["Insufficient points", { status: 409, error: "Insufficient points." }],
  ["On cooldown", { status: 429, error: "Redeem is on cooldown." }],
  ["Stream limit reached", { status: 409, error: "Redeem stream limit reached." }],
  ["User stream limit reached", { status: 409, error: "Redeem user limit reached." }],
]);

export function jsonError(error: string, status: number) {
  return NextResponse.json({ error }, { status });
}

export function parseJsonObject(value: unknown): JsonRecord | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }
  return value as JsonRecord;
}

export function findForbiddenAuthorityField(
  body: JsonRecord,
  params: URLSearchParams,
  fields: readonly string[]
): string | null {
  for (const field of fields) {
    if (Object.prototype.hasOwnProperty.call(body, field) || params.has(field)) {
      return field;
    }
  }
  return null;
}

function parseAction(
  body: JsonRecord,
  requireSubscriberId: boolean
): OkResult<CreatorAction> | ErrorResult {
  const redeemId = body.redeem_id;
  if (typeof redeemId !== "string" || !UUID_PATTERN.test(redeemId)) {
    return { ok: false, response: jsonError("Invalid redeem_id.", 400) };
  }

  let subscriberId = "";
  if (requireSubscriberId) {
    const value = body.subscriber_id;
    if (typeof value !== "string" || !UUID_PATTERN.test(value)) {
      return { ok: false, response: jsonError("Invalid subscriber_id.", 400) };
    }
    subscriberId = value;
  }

  const inputText = body.input_text;
  if (
    inputText !== undefined &&
    inputText !== null &&
    typeof inputText !== "string"
  ) {
    return { ok: false, response: jsonError("Invalid input_text.", 400) };
  }

  const inputData = body.input_data;
  if (
    inputData !== undefined &&
    inputData !== null &&
    (typeof inputData !== "object" || Array.isArray(inputData))
  ) {
    return { ok: false, response: jsonError("Invalid input_data.", 400) };
  }

  return {
    ok: true,
    value: {
      redeemId,
      subscriberId,
      inputText: typeof inputText === "string" ? inputText : null,
      inputData: parseJsonObject(inputData),
    },
  };
}

export function parseViewerAction(body: JsonRecord): OkResult<ViewerAction> | ErrorResult {
  const result = parseAction(body, false);
  if (!result.ok) {
    return result;
  }
  return {
    ok: true,
    value: {
      redeemId: result.value.redeemId,
      inputText: result.value.inputText,
      inputData: result.value.inputData,
    },
  };
}

export function parseCreatorAction(body: JsonRecord): OkResult<CreatorAction> | ErrorResult {
  return parseAction(body, true);
}

async function resolveSessionProfileId(): Promise<string | null> {
  try {
    const sessionClient = await createClient();
    const {
      data: { user },
    } = await sessionClient.auth.getUser();

    if (!user?.id || !UUID_PATTERN.test(user.id)) {
      return null;
    }

    const admin = createAdminClient();
    const { data, error } = await admin
      .from("profiles")
      .select("id")
      .eq("id", user.id)
      .maybeSingle();

    if (error || !data) {
      return null;
    }

    const profileId = (data as JsonRecord).id;
    return typeof profileId === "string" && UUID_PATTERN.test(profileId)
      ? profileId
      : null;
  } catch {
    return null;
  }
}

export async function resolveViewerSessionProfileId(): Promise<string | null> {
  return resolveSessionProfileId();
}

export async function resolveCreatorSessionProfileId(): Promise<string | null> {
  return resolveSessionProfileId();
}

function internalError(): ErrorResult {
  return { ok: false, response: jsonError("Internal server error", 500) };
}

async function loadRedeem(redeemId: string): Promise<OkResult<RedeemRow> | ErrorResult> {
  try {
    const admin = createAdminClient();
    const { data, error } = await admin
      .from("redeems")
      .select("id, creator_id, status")
      .eq("id", redeemId)
      .maybeSingle();

    if (error) {
      return internalError();
    }
    if (!data) {
      return { ok: false, response: jsonError("Redeem not found.", 404) };
    }

    const row = data as JsonRecord;
    if (typeof row.creator_id !== "string" || !UUID_PATTERN.test(row.creator_id)) {
      return { ok: false, response: jsonError("Redeem not found.", 404) };
    }

    return {
      ok: true,
      value: {
        creatorId: row.creator_id,
        status: typeof row.status === "string" ? row.status : "",
      },
    };
  } catch {
    return internalError();
  }
}

async function requireFanPoints(
  creatorId: string,
  subscriberId: string
): Promise<OkResult<true> | ErrorResult> {
  try {
    const admin = createAdminClient();
    const { data, error } = await admin
      .from("fan_points")
      .select("creator_id, subscriber_id")
      .eq("creator_id", creatorId)
      .eq("subscriber_id", subscriberId)
      .maybeSingle();

    if (error) {
      return internalError();
    }
    if (!data) {
      return {
        ok: false,
        response: jsonError(
          "Subscriber points account is invalid for this creator.",
          403
        ),
      };
    }
    return { ok: true, value: true };
  } catch {
    return internalError();
  }
}

export async function authorizeViewerSpend(
  input: ViewerSpendInput
): Promise<OkResult<AuthorizedSpend> | ErrorResult> {
  const redeem = await loadRedeem(input.redeemId);
  if (!redeem.ok) {
    return redeem;
  }
  if (redeem.value.status !== "active") {
    return { ok: false, response: jsonError("Redeem is not active.", 409) };
  }

  const fanPoints = await requireFanPoints(redeem.value.creatorId, input.viewerId);
  if (!fanPoints.ok) {
    return fanPoints;
  }

  return {
    ok: true,
    value: { creatorId: redeem.value.creatorId, subscriberId: input.viewerId },
  };
}

export async function authorizeCreatorSpend(
  input: CreatorSpendInput
): Promise<OkResult<AuthorizedSpend> | ErrorResult> {
  const redeem = await loadRedeem(input.redeemId);
  if (!redeem.ok) {
    return redeem;
  }
  if (redeem.value.creatorId !== input.creatorId) {
    return {
      ok: false,
      response: jsonError("Creator does not own this redeem.", 403),
    };
  }
  if (redeem.value.status !== "active") {
    return { ok: false, response: jsonError("Redeem is not active.", 409) };
  }

  const fanPoints = await requireFanPoints(input.creatorId, input.subscriberId);
  if (!fanPoints.ok) {
    return fanPoints;
  }

  return {
    ok: true,
    value: { creatorId: input.creatorId, subscriberId: input.subscriberId },
  };
}

export async function executeSpendRpc(
  input: SpendRpcInput
): Promise<OkResult<unknown> | ErrorResult> {
  try {
    const admin = createAdminClient();
    const { data, error } = await admin.rpc("spend_fan_points", {
      p_creator_id: input.creatorId,
      p_redeem_id: input.redeemId,
      p_subscriber_id: input.subscriberId,
      p_input_text: input.inputText,
      p_input_data: input.inputData,
    });

    if (error) {
      const message = typeof error.message === "string" ? error.message : "";
      const mapped = BUSINESS_ERRORS.get(message);
      return mapped
        ? { ok: false, response: jsonError(mapped.error, mapped.status) }
        : internalError();
    }

    return { ok: true, value: data };
  } catch {
    return internalError();
  }
}
