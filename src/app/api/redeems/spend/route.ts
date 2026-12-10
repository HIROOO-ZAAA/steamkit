import type { NextRequest } from "next/server";
import {
  authorizeViewerSpend,
  executeSpendRpc,
  findForbiddenAuthorityField,
  jsonError,
  parseJsonObject,
  parseViewerAction,
  resolveViewerSessionProfileId,
  VIEWER_FORBIDDEN_AUTHORITY_FIELDS,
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
  const forbidden = findForbiddenAuthorityField(
    body,
    params,
    VIEWER_FORBIDDEN_AUTHORITY_FIELDS
  );
  if (forbidden) {
    return jsonError(`Forbidden authority field: ${forbidden}.`, 400);
  }

  const action = parseViewerAction(body);
  if (!action.ok) {
    return action.response;
  }

  const viewerId = await resolveViewerSessionProfileId();
  if (!viewerId) {
    return jsonError("Unauthorized.", 401);
  }

  const authorization = await authorizeViewerSpend({
    ...action.value,
    viewerId,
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
