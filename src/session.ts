import type { CapabilityDescriptor, ToolCallRequest, ToolCallResponse } from "./protocol.js";

export interface SessionSummary {
  sessionId: string;
  extensionId: string;
  extensionVersion: string;
  browser: string;
  openedAt: number;
  /** Unix timestamp in milliseconds, updated by extension traffic only. */
  lastSeenAt?: number;
  expiresAt: number;
  capabilities: CapabilityDescriptor[];
}

export interface CapabilityBridge {
  listSessions(): Promise<SessionSummary[]> | SessionSummary[];
  enqueueToolRequest(sessionId: string, request: Omit<ToolCallRequest, "requestId"> & { requestId?: string }): Promise<ToolCallResponse>;
}

export async function selectSession(bridge: CapabilityBridge, sessionId?: string): Promise<SessionSummary> {
  const sessions = await bridge.listSessions();
  if (sessionId) {
    const session = sessions.find((item) => item.sessionId === sessionId);
    if (!session) throw new Error("Requested PTPP session is disconnected or expired; list sessions again");
    return session;
  }
  if (sessions.length === 0) throw new Error("No PTPP extension is connected; enable its MCP bridge first");
  if (sessions.length !== 1) throw new Error("Multiple PTPP sessions are connected; specify sessionId explicitly");
  return sessions[0];
}
