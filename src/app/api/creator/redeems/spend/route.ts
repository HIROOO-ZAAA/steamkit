import type { NextRequest } from "next/server";
import {
  authorizeCreatorSpend,
  CREATOR_FORBIDDEN_AUTHORITY_FIELDS,
  executeSpendRpc,
  findForbiddenAuthorityField,
  jsonError,
  parseCreatorAction,
  parseJsonObject,
  resolveCreatorSessionProfileId,
} from "@/lib/spend/authorization";
import {
  publishSpendEvent,
  sanitizeSpendClaim,
  spendSuccessResponse,
} from "@/lib/spend/event";

export async function POST(request: NextRequest) {
  let parsedBody: unknown;
  try {
    parsedBody = await request.json();
  } catch {
    return jsonError("Invalid request body.", 400);
  }

  const body = parseJsonObject(parsedBody);
  if (!body) {
    return jsonError("Invalid request body.", 400);
  }

  const params = new URL(request.url).searchParams;
  const forbidden =
    findForbiddenAuthorityField(
      body,
      params,
      CREATOR_FORBIDDEN_AUTHORITY_FIELDS
    ) ?? (params.has("subscriber_id") ? "subscriber_id" : null);
  if (forbidden) {
    return jsonError(`Forbidden authority field: ${forbidden}.`, 400);
  }

  const action = parseCreatorAction(body);
  if (!action.ok) {
    return action.response;
  }

  const creatorId = await resolveCreatorSessionProfileId();
  if (!creatorId) {
    return jsonError("Unauthorized.", 401);
  }

  const authorization = await authorizeCreatorSpend({
    ...action.value,
    creatorId,
  });
  if (!authorization.ok) {
    return authorization.response;
  }

  const execution = await executeSpendRpc({
    ...authorization.value,
    redeemId: action.value.redeemId,
    inputText: action.value.inputText,
    inputData: action.value.inputData,
  });
  if (!execution.ok) {
    return execution.response;
  }

  const claim = sanitizeSpendClaim(execution.value);
  if (!claim) {
    return jsonError("Internal server error", 500);
  }

  publishSpendEvent(authorization.value.creatorId, claim);
  return spendSuccessResponse(claim);
}
