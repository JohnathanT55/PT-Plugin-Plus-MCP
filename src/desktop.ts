import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { loadSettings, UserError } from "./desktopConfig.js";
import { DesktopService } from "./desktopService.js";

const output = (line: string) => process.stdout.write(line + "\n");
const staticFiles = new Map([
  ["/", ["index.html", "text/html; charset=utf-8"]],
  ["/app.js", ["app.js", "text/javascript; charset=utf-8"]],
  ["/app.css", ["app.css", "text/css; charset=utf-8"]],
  ["/favicon.ico", ["favicon.ico", "image/x-icon"]],
]);

// Keep only a small, short-lived set of launch tickets and per-tab grants.
function grants(lifetime: number, singleUse = false) {
  const tokens = new Map<string, number>();
  return {
    issue() {
      const code = randomBytes(24).toString("base64url");
      if (tokens.size >= 16) tokens.delete(tokens.keys().next().value!);
      tokens.set(code, Date.now() + lifetime);
      return code;
    },
    require(code: unknown) {
      if (typeof code !== "string" || (tokens.get(code) || 0) <= Date.now())
        throw new UserError("本次访问已过期，请从托盘重新打开管理页。", 401);
      if (singleUse) tokens.delete(code);
    },
  };
}

async function readObject(req: IncomingMessage) {
  if (req.headers["content-type"]?.split(";")[0].trim().toLowerCase() !== "application/json")
    throw new UserError("请使用 JSON 请求", 415);
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 16384) throw new UserError("请求过大", 413);
    chunks.push(chunk);
  }
  let data;
  try { data = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch {}
  if (!data || typeof data !== "object" || Array.isArray(data)) throw new UserError("无效的请求格式");
  return data as Record<string, unknown>;
}

async function run() {
  const service = new DesktopService(loadSettings(true), output);
  const tickets = grants(60_000, true);
  const pages = grants(8 * 3600_000);
  let origin = "";
  let closing = false;
  let queue = Promise.resolve();
  function serialize<T>(work: () => Promise<T>) {
    const result = queue.then(work);
    queue = result.then(() => {}, () => {});
    return result;
  }

  async function handle(req: IncomingMessage, res: ServerResponse) {
    const path = req.url ?? "";
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Content-Security-Policy", "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
    res.setHeader("Cross-Origin-Opener-Policy", "same-origin");
    if (closing || "http://" + req.headers.host !== origin ||
      (req.headers.origin !== undefined && req.headers.origin !== origin) ||
      (req.method === "POST" && req.headers.origin !== origin))
      throw new UserError("拒绝访问", 403);
    const asset = staticFiles.get(path);
    if (asset && req.method === "GET") {
      res.setHeader("Content-Type", asset[1]);
      // The four build-time assets are tiny. Avoid spinning up libuv's
      // persistent filesystem worker pool just to serve this local page.
      res.end(readFileSync(join(import.meta.dirname, "../web", asset[0])));
      return;
    }
    const json = (data: unknown) => {
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      res.end(JSON.stringify(data));
    };
    if (req.method === "POST" && path === "/api/auth") {
      tickets.require((await readObject(req)).code);
      return json({ token: pages.issue() });
    }
    const bearer = req.headers.authorization;
    pages.require(bearer?.startsWith("Bearer ") ? bearer.slice(7) : undefined);
    if (req.method === "GET" && path === "/api/status") return json(service.status());
    if (req.method === "POST") {
      const body = await readObject(req);
      if (closing) throw new UserError("管理服务正在退出", 503);
      if (path === "/api/pair") return json(service.pairing());
      if (path === "/api/service") return json(await serialize(() => service.command(body.action)));
      if (path === "/api/settings") return json(await serialize(() => service.change(body)));
      if (path === "/api/test") return json(await service.test());
    }
    throw new UserError("未知接口", 404);
  }

  const server = createServer({ requestTimeout: 10000, headersTimeout: 5000 }, (req, res) => {
    handle(req, res).catch(err => {
      if (res.headersSent) return res.destroy();
      const safe = err instanceof UserError ? err : new UserError("本机管理请求失败", 500);
      res.writeHead(safe.status, { "Content-Type": "application/json; charset=utf-8" });
      res.end(JSON.stringify({ error: safe.message }));
    });
  });
  server.maxConnections = 32;
  server.keepAliveTimeout = 3000;
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error();
  origin = "http://127.0.0.1:" + address.port;

  function shutdown() {
    if (closing) return;
    closing = true;
    server.close();
    server.closeAllConnections();
    void serialize(() => service.command("stop")).finally(() => process.exit(0));
  }
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
  process.stdout.on("error", shutdown);
  void serialize(() => service.command("start"));
  const controls = createInterface({ input: process.stdin, terminal: false });
  controls.on("close", shutdown);
  controls.on("line", line => {
    if (closing) return;
    if (line === "QUIT") return shutdown();
    if (line === "OPEN") return output("URL " + origin + "/#" + tickets.issue());
    if (["STOP", "START", "RESTART"].includes(line))
      void serialize(() => service.command(line.toLowerCase())).catch(() => output("ERROR"));
  });
}

run().catch(() => { output("ERROR"); process.exitCode = 2; });
