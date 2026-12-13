import { loadSettings } from "./desktopConfig.js";

// Reuse the CLI transport without putting a pairing token in client config.
const { token, port } = loadSettings(false);
process.env.PTPP_MCP_BRIDGE_TOKEN = token;
process.env.PTPP_MCP_BRIDGE_PORT = String(port);
process.argv.push("--connect");
await import("./main.js");
