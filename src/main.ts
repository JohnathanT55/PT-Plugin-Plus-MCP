import { startBridge } from "./bridge.js";

// Pair the extension with this environment token. Never log credentials.
if (!process.env.PTPP_MCP_BRIDGE_TOKEN?.trim()) throw new Error("Set PTPP_MCP_BRIDGE_TOKEN before starting the bridge");
const connectOnly = process.argv.includes("--connect");
const stdio = connectOnly || process.argv.includes("--stdio");
const bridge = connectOnly ? undefined : await startBridge();
if (bridge) console.error(`[PTPP MCP] Local bridge listening on port ${bridge.port}`);
let mcp: ReturnType<typeof import("./mcp.js").createMcpServer> | undefined;
if (stdio) {
  const [{ StdioServerTransport }, { createHttpBridgeClient, createMcpServer }] = await Promise.all([
    import("@modelcontextprotocol/sdk/server/stdio.js"),
    import("./mcp.js"),
  ]);
  const access = bridge ?? createHttpBridgeClient(`http://127.0.0.1:${Number(process.env.PTPP_MCP_BRIDGE_PORT ?? 19799)}`, process.env.PTPP_MCP_BRIDGE_TOKEN);
  mcp = createMcpServer(access);
  await mcp.connect(new StdioServerTransport());
}

const close = async () => {
  await mcp?.close();
  await bridge?.close();
  process.exit(0);
};
process.once("SIGINT", close);
process.once("SIGTERM", close);
if (stdio) process.stdin.once("end", close);
