export const PTPP_MCP_PROTOCOL_VERSION = 1;

export interface BridgeHandshakeRequest {
  protocol: typeof PTPP_MCP_PROTOCOL_VERSION;
  extensionId: string;
  extensionVersion: string;
  browser: string;
  requestedCapabilities: string[];
}

export interface BridgeHandshakeResponse {
  ok: true;
  protocol: typeof PTPP_MCP_PROTOCOL_VERSION;
  serverVersion: string;
  status: "ready" | "degraded";
  capabilities: string[];
}

export const bridgeHandshakeResponse: BridgeHandshakeResponse = {
  ok: true,
  protocol: PTPP_MCP_PROTOCOL_VERSION,
  serverVersion: "1.0.0",
  status: "ready",
  capabilities: ["assistant.chat", "assistant.test", "capability.sessions"],
};
