<script setup>
import { computed, onBeforeUnmount, onMounted, reactive, ref, shallowRef } from "vue";
import {
  mdiAlertCircleOutline, mdiCheck, mdiCheckCircleOutline, mdiChevronRight, mdiClockOutline,
  mdiClose, mdiContentCopy, mdiFileDownloadOutline, mdiFirefox, mdiGoogleChrome,
  mdiInformationOutline, mdiLinkVariant, mdiLockOutline, mdiMemory, mdiMicrosoftEdge,
  mdiMonitorDashboard, mdiPlay, mdiRefresh, mdiRestart, mdiRobotOutline, mdiServerOutline,
  mdiStop, mdiTuneVariant, mdiWeb, mdiWindowRestore,
} from "@mdi/js";

const props = defineProps({ code: String });
const storageKey = "ptpp-mcp-manager";
const status = shallowRef(null);
const page = ref("overview");
const busy = ref("");
const stale = ref("");
const expired = ref(false);
const message = ref("");
const failed = ref(false);
const refreshedAt = ref(null);
const pairDialog = ref(null);
const pairMessage = ref("");
const modelTest = ref(null);
const form = reactive({});
const saved = shallowRef({});
let token = "";
let timer;
let readId = 0;

const ready = computed(() => !!status.value && !stale.value && !busy.value && !expired.value);
const modelConfigured = computed(() => !!(status.value?.aiEndpoint && status.value?.aiModel));
const dirty = computed(() => Object.keys(saved.value).some((key) => form[key] !== saved.value[key]));
const endpointChanged = computed(() => status.value?.hasApiKey && form.aiEndpoint.trim() !== status.value.aiEndpoint);
const portChanged = computed(() => Number(form.port) !== status.value?.port);
const conflict = computed(() => dirty.value && !sameSettings(status.value, saved.value));
const canTest = computed(() => ready.value && status.value.running && modelConfigured.value && !dirty.value);
const modelLabel = computed(() => {
  if (busy.value === "test") return "测试中…";
  if (!modelConfigured.value) return "未配置";
  if (!modelTest.value) return "未测试";
  return modelTest.value.ok ? "测试通过" : "测试失败";
});
const sessions = computed(() => (status.value?.sessions || []).map((session) => {
  const browser = String(session.browser).toLowerCase();
  const [name, icon] = browser === "chrome" ? ["Chrome", mdiGoogleChrome] :
    browser === "edge" ? ["Edge", mdiMicrosoftEdge] :
    browser === "firefox" ? ["Firefox", mdiFirefox] : ["其他浏览器", mdiWeb];
  const last = new Date(session.lastSeenAt);
  const valid = Number.isFinite(last.getTime());
  return {
    name, icon, version: session.version, capabilities: session.capabilities,
    last: valid ? last : null,
    active: valid && refreshedAt.value - last <= 65_000,
  };
}));
const online = computed(() => sessions.value.filter((s) => s.active).length);

function uptime(seconds) {
  if (seconds < 60) return seconds + " 秒";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return minutes + " 分钟";
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return hours + " 小时 " + minutes % 60 + " 分";
  return Math.floor(hours / 24) + " 天 " + hours % 24 + " 小时";
}
function time(date) {
  return date?.toLocaleTimeString("zh-CN", { hour12: false }) ?? "—";
}
function settings(data) {
  return {
    port: data.port, aiEndpoint: data.aiEndpoint, aiModel: data.aiModel,
    aiApiKey: "", clearApiKey: false, timeout: data.aiTimeoutMs / 1000, hasApiKey: data.hasApiKey,
  };
}
function sameSettings(data, prior) {
  const current = settings(data);
  return ["port", "aiEndpoint", "aiModel", "timeout", "hasApiKey"].every((key) => current[key] === prior[key]);
}
function resetForm() {
  saved.value = settings(status.value);
  Object.assign(form, saved.value);
  message.value = "";
}
function receive(data, reset = false) {
  if (status.value && (!sameSettings(data, settings(status.value)) || !data.running)) modelTest.value = null;
  status.value = data;
  refreshedAt.value = new Date();
  stale.value = "";
  if (reset || (!dirty.value && !sameSettings(data, saved.value))) resetForm();
}
async function api(path, body) {
  const headers = {};
  if (token) headers.Authorization = "Bearer " + token;
  if (body) headers["Content-Type"] = "application/json";
  const response = await fetch("/api/" + path, {
    method: body ? "POST" : "GET", headers, body: body ? JSON.stringify(body) : undefined,
    cache: "no-store", redirect: "error", credentials: "omit",
    signal: AbortSignal.timeout(path === "test" ? 75_000 : 15_000),
  }).catch(() => { throw new Error("管理服务未响应，请检查托盘程序后重试。"); });
  const result = await response.json().catch(() => null);
  if (response.status === 401 || response.status === 403 || (path === "auth" && !response.ok)) {
    expired.value = true;
    token = "";
    form.aiApiKey = "";
    pairDialog.value?.close();
    try { sessionStorage.removeItem(storageKey); } catch { /* use memory only */ }
  }
  if (!response.ok || !result) throw new Error(result?.error || "管理服务未返回有效结果。");
  return result;
}

function schedule() {
  clearTimeout(timer);
  if (!document.hidden && !expired.value && !busy.value && token) timer = setTimeout(refresh, 5000);
}
async function refresh() {
  if (busy.value || expired.value || !token) return;
  clearTimeout(timer);
  const id = ++readId;
  try {
    const data = await api("status");
    if (id === readId) receive(data);
  } catch (error) {
    if (id === readId) stale.value = error.message;
  } finally {
    if (id === readId) schedule();
  }
}
function visibilityChanged() {
  if (document.hidden) clearTimeout(timer);
  else void refresh();
}
async function authenticate() {
  try {
    if (props.code) {
      token = (await api("auth", { code: props.code })).token;
      try { sessionStorage.setItem(storageKey, token); } catch { /* use memory only */ }
    } else {
      try { token = sessionStorage.getItem(storageKey) || ""; } catch { /* use memory only */ }
    }
    if (!token) expired.value = true;
    else await refresh();
  } catch (error) {
    stale.value = error.message;
  }
}
onMounted(() => {
  document.addEventListener("visibilitychange", visibilityChanged);
  void authenticate();
});
onBeforeUnmount(() => {
  clearTimeout(timer);
  document.removeEventListener("visibilitychange", visibilityChanged);
});

function navigate(to) {
  page.value = to;
  message.value = "";
}
async function run(action, task) {
  if (!ready.value) return;
  ++readId;
  clearTimeout(timer);
  busy.value = action;
  message.value = "";
  failed.value = false;
  try {
    await task();
  } catch (error) {
    failed.value = true;
    message.value = error.message;
    if (action === "test") modelTest.value = { ok: false };
  } finally {
    busy.value = "";
    schedule();
  }
}
function control(action) {
  return run(action, async () => {
    receive(await api("service", { action }));
    modelTest.value = null;
    if (!status.value.error) message.value = action === "stop" ? "服务已停止，浏览器连接已断开。" :
      "服务已启动，已配对的扩展会自动尝试连接。";
  });
}
function save() {
  if (!dirty.value || conflict.value) return;
  if (endpointChanged.value && !form.aiApiKey.trim() && !form.clearApiKey) {
    failed.value = true;
    message.value = "更换模型地址时，请重新填写密钥或勾选清除已保存的密钥。";
    return;
  }
  return run("save", async () => {
    const changed = portChanged.value;
    const payload = {
      port: form.port, aiEndpoint: form.aiEndpoint.trim(), aiModel: form.aiModel.trim(),
      aiTimeoutMs: Math.round(form.timeout * 1000),
    };
    if (form.clearApiKey) payload.clearApiKey = true;
    else if (form.aiApiKey.trim()) payload.aiApiKey = form.aiApiKey.trim();
    receive(await api("settings", payload), true);
    modelTest.value = null;
    if (!status.value.error) message.value = changed ?
      "已保存。请在每个已配对的浏览器中更新服务地址。" : "设置已保存。";
  });
}
function testModel() {
  if (!canTest.value) return;
  return run("test", async () => {
    modelTest.value = await api("test", {});
    message.value = "模型响应正常，耗时 " + modelTest.value.elapsedMs + " 毫秒。";
  });
}
function openPair() {
  pairMessage.value = "";
  pairDialog.value.showModal();
}
async function copyValue(kind) {
  if (!ready.value) return;
  const inDialog = pairDialog.value?.open;
  const label = kind === "token" ? "配对令牌" : "服务地址";
  let notice;
  try {
    const value = kind === "token" ? (await api("pair", {})).token : status.value.address;
    if (kind === "token" && !pairDialog.value?.open) return;
    await navigator.clipboard.writeText(value);
    notice = label + "已复制。";
    failed.value = false;
  } catch {
    notice = "复制失败，请允许此页面写入剪贴板后重试。";
    failed.value = true;
  }
  if (inDialog) pairMessage.value = notice;
  else message.value = notice;
}
function downloadReport() {
  const data = {
    version: status.value.version, running: status.value.running, memoryMiB: status.value.memoryMiB,
    sessions: sessions.value.map(({ name, version, capabilities, last }) => ({
      browser: name, version: /^[0-9][0-9a-zA-Z.+_-]{0,48}$/.test(version) ? version : "unknown",
      capabilities: Number(capabilities), lastSeenAt: last?.toISOString() ?? null,
    })),
  };
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = "ptpp-mcp-diagnostics.json";
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}
</script>

<template>
  <header>
    <div class="wrap bar">
      <div class="brand">
        <svg width="33" height="33" viewBox="0 0 36 36" aria-hidden="true">
          <rect width="36" height="36" rx="10" fill="#12634f"/>
          <path d="M11 25V12h9a4 4 0 0 1 0 8h-5" stroke="#fff" fill="none" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round"/>
          <circle cx="24" cy="25" r="3" fill="#c2f08b"/>
        </svg>
        PTPP MCP
      </div>
      <nav v-if="status && !expired" aria-label="管理">
        <button :aria-current="page === 'overview' ? 'page' : null" @click="navigate('overview')">
          <Icon :path="mdiMonitorDashboard"/>概览
        </button>
        <button :aria-current="page === 'settings' ? 'page' : null" @click="navigate('settings')">
          <Icon :path="mdiTuneVariant"/>设置<span v-if="dirty" class="unsaved" title="有未保存的修改"></span>
        </button>
      </nav>
      <div class="local"><Icon :path="mdiLockOutline" :size="15"/>仅限本机</div>
    </div>
  </header>
  <main class="wrap">
    <section v-if="expired" class="panel empty">
      <Icon :path="mdiLockOutline" :size="36"/><h1>请从托盘打开管理页</h1>
      <p>当前页面没有有效的管理授权。请通过 PTPP MCP 托盘菜单重新打开。</p>
    </section>
    <section v-else-if="!status" class="panel empty">
      <Icon :path="mdiServerOutline" :size="36"/>
      <p role="status">{{ stale || "正在连接本机管理服务…" }}</p>
      <button v-if="stale" @click="token ? refresh() : authenticate()">重试</button>
    </section>
    <template v-else>
      <div class="title row">
        <h1>{{ page === "overview" ? "服务概览" : "服务设置" }}</h1>
        <button class="quiet" :disabled="!!busy" @click="refresh" title="刷新状态">
          <Icon :path="mdiRefresh" :size="16"/> {{ time(refreshedAt) }} 更新
        </button>
      </div>
      <div v-if="stale" class="notice error" role="alert">
        <Icon :path="mdiAlertCircleOutline"/><span>{{ stale }} 下方显示上次获取的状态。</span>
      </div>
      <div v-if="status.error" class="notice error" role="alert">
        <Icon :path="mdiAlertCircleOutline"/><span>{{ status.error }}</span>
        <button v-if="page !== 'settings'" class="text-link" @click="navigate('settings')">检查端口</button>
      </div>
      <div v-if="message" class="notice" :class="{error: failed}" role="status">
        <Icon :path="failed ? mdiAlertCircleOutline : mdiCheckCircleOutline"/><span>{{ message }}</span>
        <button class="icon" aria-label="关闭提示" @click="message = ''"><Icon :path="mdiClose"/></button>
      </div>
      <div v-if="page === 'overview'" class="columns">
        <div class="stack">
          <section class="panel service" :class="{inactive: !status.running}">
            <svg class="device" viewBox="0 0 210 178" fill="none" aria-hidden="true">
              <path d="M0 55l68 40v40l51 30 89-52M82 6l127 75-25 14M8 115l69 41 126-75" stroke="currentColor" opacity=".22" stroke-dasharray="4 4"/>
              <path d="M9 87l88 51 97-56M27 137l106-61 44 25" stroke="currentColor" opacity=".52"/>
              <g stroke="currentColor" stroke-linejoin="round" stroke-width="1.45">
                <path fill="#fff" d="M55 91l51 29 51-29v17l-51 30-51-30z"/>
                <path fill="#def4e9" d="M106 120l51-29v17l-51 30z"/>
                <path fill="#eefaf5" d="M55 91l51-30 51 30-51 29z"/>
                <path fill="#fff" d="M55 67l51 29 51-29v17l-51 30-51-30z"/>
                <path fill="#def4e9" d="M106 96l51-29v17l-51 30z"/>
                <path fill="#eefaf5" d="M55 67l51-30 51 30-51 29z"/>
                <path fill="#fff" d="M55 43l51 29 51-29v17l-51 30-51-30z"/>
                <path fill="#def4e9" d="M106 72l51-29v17l-51 30z"/>
                <path fill="#fff" d="M55 43l51-30 51 30-51 29z"/>
                <path d="M80 42l26-15 26 15-26 15z" fill="currentColor"/>
                <path d="M95 42l10 6 13-9" stroke="white" stroke-width="3" stroke-linecap="round"/>
                <path d="M65 57l19 11m-19 13 19 11m-19 13 19 11m40-46v5m5-8v5m5-8v5m5-8v5m-15 28v5m5-8v5m5-8v5m5-8v5m-15 28v5m5-8v5m5-8v5m5-8v5" stroke-linecap="round"/>
                <g fill="#c2f08b">
                  <circle cx="95" cy="74" r="2.6"/><circle cx="95" cy="98" r="2.6"/><circle cx="95" cy="122" r="2.6"/>
                  <circle cx="9" cy="87" r="4"/><circle cx="194" cy="82" r="4"/><circle cx="27" cy="137" r="4"/>
                </g>
              </g>
            </svg>
            <div class="service-body">
              <div class="eyebrow">MCP BRIDGE</div>
              <h2><i class="dot" :class="{on: status.running}"></i>{{ status.running ? "服务运行中" : "服务已停止" }}</h2>
              <div class="address">
                <code>{{ status.address }}</code>
                <button class="icon" aria-label="复制服务地址" title="复制服务地址" :disabled="!ready" @click="copyValue('address')"><Icon :path="mdiContentCopy" :size="16"/></button>
              </div>
              <div class="tools">
                <button class="primary" :disabled="!ready" @click="control(status.running ? 'restart' : 'start')">
                  <Icon :path="status.running ? mdiRestart : mdiPlay"/>
                  {{ busy === "restart" ? "正在重启…" : busy === "start" ? "正在启动…" : status.running ? "重启服务" : "启动服务" }}
                </button>
                <button v-if="status.running" :disabled="!ready" @click="control('stop')">
                  <Icon :path="mdiStop"/>{{ busy === "stop" ? "正在停止…" : "停止" }}
                </button>
                <button v-else @click="navigate('settings')">修改端口</button>
              </div>
            </div>
            <div class="metrics">
              <span><Icon :path="mdiClockOutline" :size="16"/>运行时长 <b>{{ status.running ? uptime(status.uptimeSeconds) : "—" }}</b></span>
              <span title="仅统计桥服务进程的工作集，不包含托盘和浏览器"><Icon :path="mdiMemory" :size="17"/>服务内存 <b>{{ status.memoryMiB }} MiB</b></span>
            </div>
          </section>
          <section class="panel browsers">
            <div class="row">
              <h2><Icon :path="mdiWindowRestore" :size="21"/>浏览器连接</h2>
              <span class="pill" :class="{good: online}">{{ online }} 个在线</span>
            </div>
            <template v-if="sessions.length">
              <div v-for="(item, index) in sessions" :key="index" class="browser">
                <div class="browser-icon"><Icon :path="item.icon" :size="23"/></div>
                <div class="browser-details">
                  <strong>{{ item.name }}</strong>
                  <span>扩展 {{ item.version }}</span>
                </div>
                <span class="count">{{ item.capabilities }} 项能力</span>
                <div class="activity">
                  <span :class="{green: item.active}">{{ item.active ? "在线" : "待确认" }}</span>
                  <small :title="item.last?.toLocaleString()">最近活动 {{ time(item.last) }}</small>
                </div>
              </div>
              <p v-if="online < sessions.length">超过 65 秒未收到活动记录，连接状态待确认。</p>
            </template>
            <div v-else class="empty">
              <Icon :path="mdiWeb" :size="33"/>
              <strong>{{ status.running ? "等待浏览器连接" : "服务已停止" }}</strong>
              <p>{{ status.running ? "首次使用请先配对。已配对的扩展会自动尝试重连。" : "启动服务后，扩展会自动尝试连接。" }}</p>
            </div>
          </section>
        </div>
        <div class="stack">
          <section class="panel">
            <h2><Icon :path="mdiLinkVariant" :size="22"/>扩展配对</h2>
            <p>在 Chrome 或 Edge 的 PTPP 扩展中填写服务地址和配对令牌。每个浏览器配置文件需单独配对。</p>
            <button class="wide" :disabled="!ready || !status.running" @click="openPair">配对浏览器 <Icon :path="mdiChevronRight"/></button>
          </section>
          <section class="panel model-card">
            <div class="row">
              <h2><Icon :path="mdiRobotOutline" :size="22"/>AI 模型</h2>
              <span class="pill" :class="{good: modelTest?.ok, bad: modelTest?.ok === false}">{{ modelLabel }}</span>
            </div>
            <p v-if="modelConfigured" class="model-name">{{ status.aiModel }}</p>
            <p v-else>按需连接兼容 OpenAI 的模型服务。仅使用 MCP 工具时可以留空。</p>
            <button class="text-link" @click="navigate('settings')">{{ modelConfigured ? "模型设置与测试" : "配置模型" }}<Icon :path="mdiChevronRight"/></button>
          </section>
        </div>
      </div>

      <form v-else @submit.prevent="save">
        <fieldset class="panel" :disabled="!!busy || !!stale">
          <h2><Icon :path="mdiServerOutline" :size="22"/>本机服务</h2>
          <div class="fields">
            <label>监听端口<input type="number" required min="1024" max="65535" v-model.number="form.port"/></label>
            <p>范围 1024–65535。更换端口后，需同步修改每个扩展的服务地址。</p>
          </div>
        </fieldset>
        <fieldset class="panel" :disabled="!!busy || !!stale">
          <div class="row"><h2><Icon :path="mdiRobotOutline" :size="22"/>AI 模型 <small>可选</small></h2>
            <span class="pill" :class="{good: modelTest?.ok, bad: modelTest?.ok === false}">{{ dirty ? "有未保存的修改" : modelLabel }}</span>
          </div>
          <div class="fields">
            <label>模型服务地址<input type="url" v-model="form.aiEndpoint" placeholder="https://api.example.com/v1" spellcheck="false" autocomplete="off"/></label>
            <label>模型名称<input type="text" v-model="form.aiModel" placeholder="服务商提供的模型 ID" spellcheck="false" autocomplete="off"/></label>
            <label>API 密钥<input type="password" v-model="form.aiApiKey" autocomplete="new-password"
              :placeholder="form.hasApiKey ? '已保存，留空保留原密钥' : '按模型服务要求填写'" :disabled="form.clearApiKey"/></label>
            <label>请求超时（秒）<input type="number" v-model.number="form.timeout" min="1" max="60" step="0.001" required/></label>
          </div>
          <label v-if="form.hasApiKey" class="checkbox">
            <input type="checkbox" v-model="form.clearApiKey" @change="form.aiApiKey = ''"/>保存时清除现有密钥
          </label>
          <p v-if="endpointChanged" class="warning">模型地址已更改，请重新输入密钥或勾选清除现有密钥。</p>
          <div class="test row">
            <p>{{ !status.running ? "启动服务后可测试模型。" : dirty || !modelConfigured ? "保存模型地址和名称后可测试连接。" : "测试会向已保存的模型发送一条简短请求，可能产生费用。" }}</p>
            <button type="button" :disabled="!canTest" @click="testModel">{{ busy === "test" ? "测试中…" : "测试模型" }}</button>
          </div>
        </fieldset>
        <div class="actions row">
          <p><Icon :path="mdiInformationOutline"/>{{ conflict ? "配置已在其他窗口更新，请先还原为最新配置。" :
            status.running ? "保存修改会重启服务，浏览器将短暂断开。" :
            status.error && portChanged ? "保存新端口后将尝试启动服务。" : "保存后可在概览中启动服务。" }}</p>
          <div class="tools">
            <button type="button" :disabled="!dirty || !ready" @click="resetForm">还原</button>
            <button class="primary" type="submit" :disabled="!ready || !dirty || conflict"><Icon :path="mdiCheck"/>{{ busy === "save" ? "保存中…" : "保存设置" }}</button>
          </div>
        </div>
      </form>
      <footer class="row">
        <span>PTPP MCP <code>v{{ status.version }}</code></span>
        <button class="quiet" @click="downloadReport" title="仅含服务版本、运行状态、内存与浏览器连接摘要"><Icon :path="mdiFileDownloadOutline" :size="17"/>下载脱敏诊断</button>
      </footer>
      <dialog ref="pairDialog" aria-labelledby="pair-title">
        <div class="row"><h2 id="pair-title">配对浏览器</h2><button class="icon" aria-label="关闭" @click="pairDialog.close()"><Icon :path="mdiClose" :size="22"/></button></div>
        <ol>
          <li>打开 PTPP 扩展的「常规设置 → AI 助手」，启用 MCP AI 助手。</li>
          <li>将以下地址填入「MCP bridge 地址」。
            <div class="address"><code>{{ status.address }}</code><button class="icon" :disabled="!ready" aria-label="复制服务地址" @click="copyValue('address')"><Icon :path="mdiContentCopy"/></button></div>
          </li>
          <li>复制配对令牌，粘贴到扩展的令牌栏。请勿分享令牌或将其用作模型密钥。
            <button class="primary" :disabled="!ready || !status.running" @click="copyValue('token')"><Icon :path="mdiContentCopy"/>复制配对令牌</button>
            <p role="status" :class="{warning:failed}">{{ pairMessage }}</p>
          </li>
          <li>点击「测试连接」并保存。回到概览查看浏览器是否上线。</li>
        </ol>
      </dialog>
    </template>
  </main>
</template>
