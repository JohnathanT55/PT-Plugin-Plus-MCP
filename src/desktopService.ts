import { startBridge, type RunningBridge } from "./bridge.js";
import { saveSettings, updateSettings, UserError, type Settings } from "./desktopConfig.js";

export type State = "READY" | "BUSY" | "ERROR" | "STOPPED";

function startFailure(err: unknown) {
  return (err as NodeJS.ErrnoException).code === "EADDRINUSE"
    ? new UserError("端口已被占用。请先停止原服务或更换端口。", 409)
    : new UserError("无法启动本机服务，请检查端口和系统权限。", 503);
}

export class DesktopService {
  private bridge?: RunningBridge;
  private since = 0;
  private failure: UserError | null = null;
  private testing = false;

  constructor(private config: Settings, private readonly notify: (state: State) => void) {}

  status() {
    const { port, aiModel, aiTimeoutMs, aiEndpoint, aiApiKey } = this.config;
    return {
      version: process.env.PTPP_DESKTOP_VERSION,
      port, aiModel, aiTimeoutMs, aiEndpoint, hasApiKey: !!aiApiKey,
      running: !!this.bridge, error: this.failure?.message ?? null,
      address: "http://127.0.0.1:" + port,
      memoryMiB: Math.round(process.memoryUsage.rss() / 104857.6) / 10,
      uptimeSeconds: this.bridge ? Math.max(0, Math.floor((Date.now() - this.since) / 1000)) : 0,
      sessions: this.bridge?.listSessions().map(s => ({
        browser: s.browser, version: s.extensionVersion, capabilities: s.capabilities.length,
        lastSeenAt: new Date(s.lastSeenAt ?? s.openedAt).toISOString(),
      })) ?? [],
    };
  }

  pairing() { return { token: this.config.token }; }

  private ready(bridge: RunningBridge) {
    this.bridge = bridge;
    this.since = Date.now();
    this.failure = null;
    this.notify("READY");
  }

  async command(action: unknown) {
    if (action !== "start" && action !== "stop" && action !== "restart") throw new UserError("无效的服务操作");
    if (action !== "start") {
      await this.bridge?.close();
      this.bridge = undefined;
      this.failure = null;
      if (action === "stop") {
        this.notify("STOPPED");
        return this.status();
      }
    }
    if (!this.bridge) {
      try { this.ready(await startBridge(this.config)); }
      catch (err) {
        this.failure = startFailure(err);
        this.notify(this.failure.status === 409 ? "BUSY" : "ERROR");
      }
    }
    return this.status();
  }

  async change(body: Record<string, unknown>) {
    const next = updateSettings(this.config, body);
    const changingPort = next.port !== this.config.port;
    if (JSON.stringify(next) === JSON.stringify(this.config)) return this.status();
    // Bind the new port before touching the existing listener. Same-port
    // changes must release it first and restore the old config on failure.
    const previous = this.bridge;
    const restart = !!previous || (!!this.failure && changingPort);
    const rebind = previous && !changingPort;
    if (rebind) {
      await previous.close();
      this.bridge = undefined;
    }
    let candidate: RunningBridge | undefined;
    try {
      if (restart) candidate = await startBridge(next).catch(err => { throw startFailure(err); });
      saveSettings(next);
    } catch (err) {
      await candidate?.close();
      if (rebind) await this.command("start");
      if (err instanceof UserError) throw err;
      throw new UserError("无法保存本机配置，请检查当前用户的文件权限。", 500);
    }
    this.config = next;
    if (candidate) this.ready(candidate);
    if (changingPort) await previous?.close();
    return this.status();
  }

  async test() {
    const { aiEndpoint, aiModel, aiApiKey, aiTimeoutMs } = this.config;
    if (!this.bridge) throw new UserError("请先启动服务");
    if (!aiEndpoint || !aiModel) throw new UserError("请先保存模型地址和名称");
    if (this.testing) throw new UserError("模型测试正在进行", 409);
    this.testing = true;
    const start = Date.now();
    try {
      const { normalizeEndpoint } = await import("./ai.js");
      const response = await fetch(normalizeEndpoint(aiEndpoint), {
        method: "POST", redirect: "error", signal: AbortSignal.timeout(aiTimeoutMs),
        headers: { "Content-Type": "application/json", ...(aiApiKey && { Authorization: "Bearer " + aiApiKey }) },
        body: JSON.stringify({ model: aiModel, messages: [{ role: "user", content: "Reply OK." }], stream: false, max_tokens: 64 }),
      });
      if (!response.ok) {
        await response.body?.cancel();
        throw new UserError("模型服务返回 HTTP " + response.status, 502);
      }
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of response.body!) {
        size += chunk.length;
        if (size > 256 * 1024) throw new UserError("测试响应过大", 502);
        chunks.push(Buffer.from(chunk));
      }
      const content = JSON.parse(Buffer.concat(chunks).toString("utf8"))?.choices?.[0]?.message?.content;
      if (typeof content !== "string" || !content.trim()) throw new UserError("模型未返回文本，请核对接口格式和模型名称。", 502);
      return { ok: true, elapsedMs: Date.now() - start };
    } catch (err) {
      if (err instanceof UserError) throw err;
      throw new UserError(err instanceof Error && err.name === "TimeoutError" ? "模型测试超时" : "模型测试失败，请检查地址和网络连接。", 502);
    } finally { this.testing = false; }
  }
}
