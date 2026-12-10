import { NextRequest } from "next/server";
import { resolveTrustedCreatorId } from "@/lib/mediashare/creator-auth";
import {
  subscribeChat,
  subscribeChampion,
  formatChatMessageSSEEvent,
  formatChampionUpdateSSEEvent,
} from "@/lib/overlay/chat-champion-sse";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const creatorId = await resolveTrustedCreatorId(request);

  if (!creatorId) {
    return new Response(JSON.stringify({ error: "Unauthorized access to chat events." }), {
      status: 401,
      headers: { "Content-Type": "application/json" },
    });
  }

  const encoder = new TextEncoder();

  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(encoder.encode(": connected\n\n"));

      const unsubChat = subscribeChat(creatorId, (chunk: string) => {
        try {
          controller.enqueue(encoder.encode(chunk));
        } catch {
          unsubChat();
        }
      });

      const unsubChampion = subscribeChampion(creatorId, (chunk: string) => {
        try {
          controller.enqueue(encoder.encode(chunk));
        } catch {
          unsubChampion();
        }
      });

      const pingInterval = setInterval(() => {
        try {
          controller.enqueue(encoder.encode(": ping\n\n"));
        } catch {
          clearInterval(pingInterval);
          unsubChat();
          unsubChampion();
        }
      }, 15000);

      request.signal.addEventListener("abort", () => {
        clearInterval(pingInterval);
        unsubChat();
        unsubChampion();
        try {
          controller.close();
        } catch {
          // Closed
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
