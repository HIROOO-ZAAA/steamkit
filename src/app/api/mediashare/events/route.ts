import { NextRequest } from "next/server";
import { subscribeMediaShare, formatMediaShareSSEEvent } from "@/lib/mediashare/sse";
import { resolveObsWidgetCreator } from "@/lib/mediashare/creator-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const creatorId = await resolveObsWidgetCreator(request);

  if (!creatorId) {
    return new Response(JSON.stringify({ error: "Unauthorized access to media share events." }), {
      status: 401,
      headers: { "Content-Type": "application/json" },
    });
  }

  const encoder = new TextEncoder();

  const stream = new ReadableStream({
    start(controller) {
      // Send initial connection event
      controller.enqueue(encoder.encode(": connected\n\n"));

      // Subscribe to broadcaster
      const unsubscribe = subscribeMediaShare(creatorId, (chunk: string) => {
        try {
          controller.enqueue(encoder.encode(chunk));
        } catch {
          unsubscribe();
        }
      });

      // 15-second heartbeat ping
      const pingInterval = setInterval(() => {
        try {
          const pingChunk = formatMediaShareSSEEvent({ type: "ping" });
          controller.enqueue(encoder.encode(pingChunk));
        } catch {
          clearInterval(pingInterval);
          unsubscribe();
        }
      }, 15000);

      // Clean up when client disconnects
      request.signal.addEventListener("abort", () => {
        clearInterval(pingInterval);
        unsubscribe();
        try {
          controller.close();
        } catch {
          // Stream already closed
        }
      });
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}
