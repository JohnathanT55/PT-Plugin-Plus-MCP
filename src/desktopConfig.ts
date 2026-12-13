import { randomBytes } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseEnv } from "node:util";

export type Settings = {
  port: number;
  aiModel: string;
  aiApiKey: string;
  aiEndpoint: string;
  aiTimeoutMs: number;
  token: string;
};

export class UserError extends Error {
  constructor(message: string, readonly status = 400) { super(message); }
}

function field(value: unknown, max: number): string {
  if (typeof value !== "string" || value.length > max || /[\u0000-\u001f\u007f]/.test(value))
    throw new UserError("配置内容过长或包含无效字符");
  return value.trim();
}

export function updateSettings(previous: Settings, body: Record<string, unknown>): Settings {
  const { port, aiTimeoutMs, clearApiKey } = body;
  if (typeof port !== "number" || !Number.isInteger(port) || port < 1024 || port > 65535)
    throw new UserError("端口范围为 1024 到 65535");
  if (typeof aiTimeoutMs !== "number" || !Number.isInteger(aiTimeoutMs) || aiTimeoutMs < 1000 || aiTimeoutMs > 60000)
    throw new UserError("超时时间范围为 1 到 60 秒");
  const aiEndpoint = field(body.aiEndpoint, 2048);
  const aiModel = field(body.aiModel, 256);
  if (aiEndpoint) {
    const url = URL.parse(aiEndpoint);
    if (!url || !["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash)
      throw new UserError("请输入 HTTP 或 HTTPS 模型地址，勿包含账号、密钥、查询参数或片段");
  }
  if (clearApiKey !== undefined && typeof clearApiKey !== "boolean") throw new UserError("清除密钥选项无效");
  const key = body.aiApiKey === undefined ? "" : field(body.aiApiKey, 4096);
  if (clearApiKey && key) throw new UserError("请在修改密钥与清除密钥中选择一项");
  if (aiEndpoint !== previous.aiEndpoint && previous.aiApiKey && !key && !clearApiKey)
    throw new UserError("更换模型地址时请重新输入或清除原密钥");
  return { port, aiEndpoint, aiModel, aiApiKey: clearApiKey ? "" : key || previous.aiApiKey,
    aiTimeoutMs, token: previous.token };
}

function crypt(action: "seal" | "open", input: Buffer): Buffer {
  const result = spawnSync(join(import.meta.dirname, "protect.exe"), [action], {
    input, timeout: 5000, windowsHide: true, maxBuffer: 128 * 1024,
  });
  if (result.status !== 0 || !result.stdout?.length) throw new Error("Windows profile protection failed");
  return result.stdout;
}

function settingsPath(): string {
  const dir = process.env.PTPP_MCP_DATA_DIR || join(process.env.LOCALAPPDATA!, "PTPP-MCP");
  mkdirSync(dir, { recursive: true });
  return join(dir, "settings.dat");
}

export function saveSettings(value: Settings, createOnly = false) {
  const file = settingsPath();
  const encrypted = crypt("seal", Buffer.from(JSON.stringify(value)));
  if (createOnly) return writeFileSync(file, encrypted, { flag: "wx" });
  const tmp = file + "." + randomBytes(8).toString("hex") + ".tmp";
  writeFileSync(tmp, encrypted, { flag: "wx" });
  try { renameSync(tmp, file); }
  catch (err) { unlinkSync(tmp); throw err; }
}

function validate(input: Settings): Settings {
  if (typeof input.token !== "string" || !/^[!-~]{1,4096}$/.test(input.token) ||
      input.token === "replace-with-a-local-random-token") throw new UserError("配对令牌无效");
  return updateSettings(input, input);
}

export function loadSettings(create: boolean): Settings {
  let buf: Buffer | undefined;
  try { buf = readFileSync(settingsPath()); }
  catch (err) {
    if (!create || (err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
  }
  const source = process.env.PTPP_MCP_IMPORT_ENV;
  if (buf) {
    if (source && create) throw new UserError("已有桌面配置，取消导入");
    return validate(JSON.parse(crypt("open", buf).toString("utf8")));
  }
  // Never evaluate arbitrary legacy variables or modify the original .env.
  const env = source ? parseEnv(readFileSync(source, "utf8")) : {};
  const settings = validate({
    port: Number(env.PTPP_MCP_BRIDGE_PORT || 19799),
    token: source ? env.PTPP_MCP_BRIDGE_TOKEN?.trim() || "" : randomBytes(32).toString("base64url"),
    aiEndpoint: env.PTPP_MCP_AI_ENDPOINT || "",
    aiModel: env.PTPP_MCP_AI_MODEL || "",
    aiApiKey: env.PTPP_MCP_AI_API_KEY || "",
    aiTimeoutMs: Number(env.PTPP_MCP_AI_TIMEOUT_MS || 30000),
  });
  saveSettings(settings, true);
  return settings;
}
