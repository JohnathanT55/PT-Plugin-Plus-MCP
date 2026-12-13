import assert from "node:assert/strict";
import { mergeContinuation, normalizeEndpoint, requestAiAssistant } from "../src/ai.js";
import { sanitizeAiRequest } from "../src/protocol.js";
import { createAssistantTools, protectToolResult, pruneExpiredWorkflows, releaseSessionWorkflows, type AiTools } from "../src/assistantTools.js";

assert.equal(normalizeEndpoint("https://example.test"), "https://example.test/v1/chat/completions");
assert.equal(normalizeEndpoint("https://example.test/v1/"), "https://example.test/v1/chat/completions");
assert.throws(() => normalizeEndpoint("file:///tmp/ai"), /HTTP 或 HTTPS/);
assert.throws(() => normalizeEndpoint("https://example.test/v1?api_key=secret"), /凭据/);

const sanitized = sanitizeAiRequest({
  mode: "result-advice",
  prompt: "  分析结果 ",
  context: {
    torrentResults: [{ title: "标题", url: "https://private.example/detail/1", password: "secret" }],
  },
});
assert.equal(sanitized.prompt, "分析结果");
assert.equal((sanitized.context?.torrentResults?.[0] as any).title, "标题");
assert.equal((sanitized.context?.torrentResults?.[0] as any).url, undefined);

const originalFetch = globalThis.fetch;
globalThis.fetch = async () => new Response(JSON.stringify({ choices: [{ message: { content: "建议" } }], model: "local" }), { status: 200 });
const response = await requestAiAssistant({ mode: "test" }, { endpoint: "https://example.test/v1", model: "model", apiKey: "secret", timeoutMs: 1_000 });
assert.equal(response.text, "建议");

const chunked = new TextEncoder().encode(JSON.stringify({ choices: [{ message: { content: "中文" } }] }));
globalThis.fetch = async () => new Response(new ReadableStream({
  start(controller) {
    for (const byte of chunked) controller.enqueue(Uint8Array.of(byte));
    controller.close();
  },
}));
const model = { endpoint: "https://example.test/v1", model: "model", apiKey: "", timeoutMs: 1_000 };
assert.equal((await requestAiAssistant({ mode: "test" }, model)).text, "中文", "decode multi-byte text split across chunks");
let sourceCanceled = false;
globalThis.fetch = async () => new Response(new ReadableStream({
  start(controller) {
    controller.enqueue(new Uint8Array(1_000_000));
    controller.enqueue(Uint8Array.of(1));
  },
  cancel() { sourceCanceled = true; },
}));
await assert.rejects(requestAiAssistant({ mode: "test" }, model), /响应过大/);
assert(sourceCanceled, "stop reading an oversized provider response without waiting for EOF");

let calls = 0;
let capturedMessages: unknown;
const tools: AiTools = {
  tools: [{ type: "function", function: { name: "ptpp__user_data__get", description: "Read complete site stats", parameters: { type: "object", properties: { siteIds: { type: "array" } } } } }],
  execute: async (name, input) => { calls++; assert.equal(name, "ptpp__user_data__get"); assert.deepEqual(input, { siteIds: ["audiences"] }); return { ok: true, result: { items: [{ nextLevel: { requirements: { uploaded: 5 }, unmet: { uploaded: 2 } } }] } }; },
  fallbackContext: async () => ({ status: "unused" }),
};
globalThis.fetch = async (_input, init) => {
  capturedMessages = JSON.parse(String(init?.body)).messages;
  if (calls === 0)
    return new Response(
      JSON.stringify({
        choices: [
          {
            finish_reason: "tool_calls",
            message: {
              content: "",
              reasoning_content: "需要先读取 Audiences 的数据。",
              tool_calls: [
                {
                  id: "call-1",
                  type: "function",
                  function: { name: "ptpp__user_data__get", arguments: JSON.stringify({ siteIds: ["audiences"] }) },
                },
              ],
            },
          },
        ],
      }),
      { status: 200 },
    );
  const assistantMessage = (capturedMessages as any[]).find((message) => message.role === "assistant" && message.tool_calls);
  assert.equal(assistantMessage?.reasoning_content, "需要先读取 Audiences 的数据。", "reasoning content is echoed for compatible tool-call providers");
  return new Response(JSON.stringify({ choices: [{ message: { content: "下一等级还差 2" } }], model: "local" }), { status: 200 });
};
const toolResponse = await requestAiAssistant({ mode: "assist", prompt: "分析 Audiences 下一等级还差多少" }, { endpoint: "https://example.test/v1", model: "model", apiKey: "secret", timeoutMs: 1_000 }, tools);
assert.equal(toolResponse.text, "下一等级还差 2");
assert.equal(calls, 1);
assert.equal(JSON.stringify(capturedMessages).includes('"role":"tool"'), true);

// A broad question may fan out more parallel tools than one step allows. The
// overflow gets a tool error and every tool_call_id still receives a reply.
let fanOutExecuted = 0;
let fanOutRound = 0;
let fanOutToolReplies: any[] = [];
const fanOutTools: AiTools = {
  tools: [{ type: "function", function: { name: "ptpp__sites__list", description: "List sites", parameters: { type: "object", properties: {} } } }],
  execute: async () => { fanOutExecuted++; return { ok: true, result: { items: [] } }; },
  fallbackContext: async () => ({ status: "unused" }),
};
globalThis.fetch = async (_input, init) => {
  fanOutRound++;
  if (fanOutRound === 1) {
    const toolCalls = Array.from({ length: 6 }, (_, index) => ({ id: `fan-${index}`, type: "function", function: { name: "ptpp__sites__list", arguments: "{}" } }));
    return new Response(JSON.stringify({ choices: [{ finish_reason: "tool_calls", message: { content: "", tool_calls: toolCalls } }] }), { status: 200 });
  }
  fanOutToolReplies = JSON.parse(String(init?.body)).messages.filter((message: any) => message.role === "tool");
  return new Response(JSON.stringify({ choices: [{ message: { content: "可以查询站点数据" } }], model: "local" }), { status: 200 });
};
const fanOutResponse = await requestAiAssistant({ mode: "assist", prompt: "介绍你可以查询哪些数据" }, { endpoint: "https://example.test/v1", model: "model", apiKey: "secret", timeoutMs: 1_000 }, fanOutTools);
assert.equal(fanOutResponse.text, "可以查询站点数据");
assert.equal(fanOutExecuted, 4, "only four tools run in one step");
assert.deepEqual(fanOutToolReplies.map((message) => message.tool_call_id), ["fan-0", "fan-1", "fan-2", "fan-3", "fan-4", "fan-5"]);
assert.match(fanOutToolReplies[4].content, /step_limit/);
assert.match(fanOutToolReplies[5].content, /step_limit/);

let continuationCalls = 0;
globalThis.fetch = async (_input, init) => {
  continuationCalls++;
  const body = JSON.parse(String(init?.body));
  assert.equal(body.max_tokens, 2_400, "AI requests use the expanded bounded output budget");
  if (continuationCalls === 1) {
    return new Response(
      JSON.stringify({ choices: [{ finish_reason: "length", message: { content: "1. audiences\n2. azusa" } }], model: "local" }),
      { status: 200 },
    );
  }
  assert.equal(body.messages.at(-1)?.role, "user", "continuation adds a user instruction after the partial answer");
  return new Response(
    JSON.stringify({ choices: [{ finish_reason: "stop", message: { content: "\n3. hdsky" } }], model: "local" }),
    { status: 200 },
  );
};
const continuedResponse = await requestAiAssistant(
  { mode: "assist", prompt: "列出全部站点" },
  { endpoint: "https://example.test/v1", model: "model", apiKey: "secret", timeoutMs: 1_000 },
);
assert.equal(continuedResponse.text, "1. audiences\n2. azusa\n3. hdsky", "a length-limited answer is continued exactly once");
assert.equal(continuationCalls, 2, "continuation is bounded to one extra request");

let completeLengthCalls = 0;
globalThis.fetch = async () => {
  completeLengthCalls++;
  return new Response(
    JSON.stringify({ choices: [{ finish_reason: completeLengthCalls === 1 ? "length" : "stop", message: { content: completeLengthCalls === 1 ? "两站均已完成。" : "<COMPLETE>" } }] }),
    { status: 200 },
  );
};
const completeLengthResponse = await requestAiAssistant(
  { mode: "assist", prompt: "总结结果" },
  { endpoint: "https://example.test/v1", model: "model", apiKey: "secret", timeoutMs: 1_000 },
);
assert.equal(completeLengthResponse.text, "两站均已完成。", "a continuation completion marker is not shown to the user");
assert.equal(completeLengthCalls, 2, "a length marker is continued even when the visible text ends with punctuation");

const settingsDescriptor = {
  id: "ptpp.settings.propose_patch",
  version: 1,
  kind: "query" as const,
  sensitivity: "private" as const,
  description: "Propose a settings change",
  confirmation: "none" as const,
  inputSchema: { type: "object" },
  outputSchema: { type: "object" },
  maxResultBytes: 65_536,
};
const settingsCalls: unknown[] = [];
const applyDescriptor = { ...settingsDescriptor, id: "ptpp.settings.apply_patch", kind: "action" as const, confirmation: "required" as const };
const settingsTools = await createAssistantTools(
  {
    listSessions: () => [
      {
        sessionId: "settings-session",
        extensionId: "extension",
        extensionVersion: "2.1.0",
        browser: "chrome",
        openedAt: Date.now(),
        expiresAt: Date.now() + 60_000,
        capabilities: [settingsDescriptor, applyDescriptor],
      },
    ],
    enqueueToolRequest: async (_sessionId, input) => {
      settingsCalls.push(input);
      return { requestId: "settings-request", ok: true, result: { status: "proposal", confirmationId: "confirmation-1", executionCapability: applyDescriptor.id, executionInput: { changes: [{ path: "searchEntity.queueConcurrency", value: 7 }] }, changes: [{ path: "searchEntity.queueConcurrency", before: 8, after: 7 }] } };
    },
  },
  { mode: "assist", prompt: "调整搜索设置" },
  "settings-session",
);
assert(settingsTools);
await settingsTools.execute("settings__propose_patch", { changes: [{ path: "searchEntity.queueConcurrency", value: 7 }] });
assert.equal(settingsCalls.length, 1, "models may omit the ptpp namespace without bypassing the registry");
assert.equal((settingsCalls[0] as any).capability, "ptpp.settings.propose_patch");
assert.equal(settingsTools.pendingConfirmations?.[0].capability, "ptpp.settings.apply_patch", "the UI confirmation executes apply, never another proposal");
assert.deepEqual(settingsTools.pendingConfirmations?.[0].input, { changes: [{ path: "searchEntity.queueConcurrency", value: 7 }] });
assert.equal(settingsTools.tools.some((item) => item.function.name === "ptpp__settings__apply_patch"), false, "execution remains human-confirmed, not exposed to the model");
assert.deepEqual(settingsTools.capabilityInventory, { callable: [settingsDescriptor.id], registeredOnly: [applyDescriptor.id] });
await settingsTools.execute("ptpp__settings__apply_patch", { changes: [{ path: "searchEntity.queueConcurrency", value: 7 }] });
assert.equal(settingsCalls.length, 1, "textual approval cannot bypass the UI confirmation");

assert.deepEqual(protectToolResult({ statistics: { uploaded: 10, downloaded: 5, trueUploaded: 0, trueDownloaded: 0 }, nextLevel: { expectedAt: "2027-03-06", registrationStatus: "incomplete", intervalRemaining: "P125D" } }), {
  statistics: { uploaded: 10, downloaded: 5 }, nextLevel: { expectedAt: "2027-03-06", registrationStatus: "incomplete", intervalRemaining: "P125D" },
});
const selectionContext = sanitizeAiRequest({ mode: "assist", prompt: "分析选中站点", context: { page: "my-data", pageInstanceId: "page-1", selection: { source: "selected", siteIds: ["site-a", "site-a"] } } });
assert.deepEqual(selectionContext.context?.selection, { source: "selected", siteIds: ["site-a"] });
assert.equal(selectionContext.context?.pageInstanceId, "page-1");
assert.deepEqual(sanitizeAiRequest({ mode: "assist", prompt: "分析选中站点", context: { selection: { source: "none", siteIds: ["ignored"] } } }).context?.selection?.siteIds, []);

const contextCalls: any[] = [];
const pageBridge = {
  listSessions: () => [{ sessionId: "page-session", extensionId: "extension", extensionVersion: "2.1.0", browser: "chrome", openedAt: 1, expiresAt: Date.now() + 60_000,
    capabilities: ["ptpp.page_context", "ptpp.user_data.get", "ptpp.sites.list"].map((id) => ({ ...settingsDescriptor, id }))
      .concat([{ ...settingsDescriptor, id: "ptpp.operations.list" }]),
  }],
  enqueueToolRequest: async (_id: string, input: any) => { contextCalls.push(input); return { requestId: "context-request", ok: true, result: { available: true, items: [] } }; },
};
const pageTools = (await createAssistantTools(pageBridge, selectionContext))!;
await pageTools.execute("ptpp__page_context", {});
assert.deepEqual(contextCalls[0].input, { page: "my-data", instanceId: "page-1" }, "live selection reads target the asking page instance");
await pageTools.execute("ptpp__page_context", { page: "search" });
assert.deepEqual(contextCalls[1].input, { page: "search" }, "an explicit different page never receives the original instance");
await pageTools.fallbackContext();
assert.deepEqual(contextCalls[2].input, { siteIds: ["site-a"], limit: 100 }, "fallback preserves selected-only scope");
const noneTools = (await createAssistantTools(pageBridge, { mode: "assist", prompt: "只分析选中站点", context: { selection: { source: "none", siteIds: [] }, siteSummary: [{ site: "site-a" }] } }))!;
assert.equal((await noneTools.fallbackContext() as any).status, "unavailable");
assert.equal(contextCalls.length, 3, "missing selection does not silently query every site");
assert(pageTools.capabilityInventory?.registeredOnly.includes("ptpp.operations.list"), "registered-only audit capabilities can be explained without claiming they are AI tools");

let inventoryMessages: any[] = [];
globalThis.fetch = async (_input, init) => { inventoryMessages = JSON.parse(String(init?.body)).messages; return new Response(JSON.stringify({ choices: [{ message: { content: "能力核对" } }] })); };
await requestAiAssistant({ mode: "assist", prompt: "核对工具" }, { endpoint: "https://example.test/v1", model: "model", apiKey: "secret", timeoutMs: 1000 }, pageTools);
assert(inventoryMessages.some((item) => item.role === "system" && item.content.includes('"registeredOnly":["ptpp.operations.list"]')));

const s4Descriptor = (id: string, confirmation: "none" | "required" = "none", inputSchema: Record<string, unknown> = { type: "object", properties: {} }) => ({
  ...settingsDescriptor, id, confirmation, inputSchema,
});
const s4Descriptors = [
  s4Descriptor("ptpp.search.start", "none", { type: "object", properties: { keyword: { type: "string" }, candidateRef: { type: "string" } }, required: ["keyword"] }),
  s4Descriptor("ptpp.search.status"), s4Descriptor("ptpp.search.results"), s4Descriptor("ptpp.search.present"),
  s4Descriptor("ptpp.search.pause"), s4Descriptor("ptpp.search.resume"), s4Descriptor("ptpp.search.cancel"), s4Descriptor("ptpp.search.retry"),
  s4Descriptor("ptpp.downloads.prepare", "none", { type: "object", properties: { jobId: { type: "string" }, resultRefs: { type: "array" } }, required: ["jobId", "resultRefs"] }),
  s4Descriptor("ptpp.downloads.submit", "required"),
  s4Descriptor("ptpp.movies.search", "none", { type: "object", properties: { query: { type: "string" } } }),
  s4Descriptor("ptpp.movies.get", "none", { type: "object", properties: { candidateRef: { type: "string" } } }),
  s4Descriptor("ptpp.movies.recommendations", "none", { type: "object", properties: { category: { type: "string" }, limit: { type: "integer" }, refresh: { type: "boolean" } } }),
];
const s4Calls: any[] = [];
const s4Bridge = {
  listSessions: () => [{ sessionId: "s4-session", extensionId: "extension", extensionVersion: "2.1.0", browser: "chrome", openedAt: Date.now(), expiresAt: Date.now() + 60_000, capabilities: s4Descriptors }],
  enqueueToolRequest: async (_sessionId: string, operation: any) => {
    s4Calls.push(operation);
    if (operation.capability === "ptpp.search.start") return { requestId: "start1234", ok: true, result: { jobId: "opaque-job-A", status: "running", resultCount: 0 } };
    if (operation.capability === "ptpp.search.status") return { requestId: "status1234", ok: true, result: { jobId: "opaque-job-A", status: "completed", resultCount: 2, paused: false } };
    if (operation.capability === "ptpp.search.results") return { requestId: "results1234", ok: true, result: { jobId: "opaque-job-A", total: 2, items: [
      { resultRef: "opaque-result-A", site: "site-a", title: "First result", size: 1024 },
      { resultRef: "opaque-result-B", site: "site-a", title: "Second result", size: 2048 },
    ] } };
    if (operation.capability === "ptpp.search.present") return { requestId: "present1234", ok: true, result: { status: "opened", presentationId: "one-shot-presentation" } };
    if (operation.capability === "ptpp.downloads.prepare") return { requestId: "prepare1234", ok: true, result: { status: "ready", plan: { count: 1, bytes: 1024 } } };
    return { requestId: "other1234", ok: true, result: { items: [] } };
  },
};
const s4ConversationId = "b2430e56-dad7-4706-abcc-8e98e3579333";
const searchTools = await createAssistantTools(s4Bridge, { mode: "assist", conversationId: s4ConversationId, prompt: "请搜索 K-On" }, "s4-session");
assert(searchTools);
assert(searchTools.tools.some((item) => item.function.name === "ptpp__search__start"));
assert(searchTools.tools.some((item) => item.function.name === "ptpp__movies__recommendations"));
assert(!searchTools.tools.some((item) => item.function.name === "ptpp__downloads__prepare"));
assert(!searchTools.tools.some((item) => item.function.name === "ptpp__downloads__submit"));
let s4ProviderMessages: any[] = [];
let s4ProviderRound = 0;
globalThis.fetch = async (_input, init) => {
  s4ProviderRound++;
  const body = JSON.parse(String(init?.body));
  s4ProviderMessages = body.messages;
  if (s4ProviderRound === 1) return new Response(JSON.stringify({ choices: [{ finish_reason: "tool_calls", message: { content: "", tool_calls: [{ id: "s4-start", type: "function", function: { name: "ptpp__search__start", arguments: JSON.stringify({ keyword: "K-On" }) } }] } }] }));
  if (s4ProviderRound === 2) return new Response(JSON.stringify({ choices: [{ finish_reason: "tool_calls", message: { content: "", tool_calls: [{ id: "s4-status", type: "function", function: { name: "ptpp__search__status", arguments: JSON.stringify({ jobId: "opaque-job-A" }) } }] } }] }));
  return new Response(JSON.stringify({ choices: [{ finish_reason: "stop", message: { content: "我开始搜索了。" } }] }));
};
const s4Response = await requestAiAssistant({ mode: "assist", conversationId: s4ConversationId, prompt: "请搜索 K-On" }, { endpoint: "https://example.test/v1", model: "model", apiKey: "secret", timeoutMs: 1_000 }, searchTools);
assert(s4Response.text.includes("搜索结果页已打开"), "AI response reports only a confirmed presentation");
assert.deepEqual(s4Calls.map((call) => call.capability), ["ptpp.search.start", "ptpp.search.status", "ptpp.search.status", "ptpp.search.results", "ptpp.search.present"], "search automatically follows model status plus start → status → results → present");
const modelVisibleS4 = JSON.stringify(s4ProviderMessages);
assert.equal(modelVisibleS4.includes("opaque-job-A"), false, "opaque job IDs are kept in the local bridge");
assert.equal(modelVisibleS4.includes("opaque-result-A"), false, "result references are kept in the local bridge");
assert.equal(modelVisibleS4.includes("one-shot-presentation"), false, "presentation IDs never reach the provider");
assert.equal(modelVisibleS4.includes(s4ConversationId), false, "conversation scope is never sent to the provider");
assert.equal(JSON.stringify(protectToolResult({ requestId: "opaque-request", confirmationId: "opaque-confirmation" })).includes("opaque-request"), false, "bridge and confirmation IDs never reach the provider");

const previewTools = await createAssistantTools(s4Bridge, { mode: "assist", conversationId: s4ConversationId, prompt: "预检第一个结果的下载目标，不要提交下载" }, "s4-session");
assert(previewTools);
const prepareTool = previewTools.tools.find((item) => item.function.name === "ptpp__downloads__prepare");
assert(prepareTool, "read-only download preflight is available only when explicitly requested");
assert.deepEqual(prepareTool.function.parameters.required, [], "local reference resolution permits a natural-language ordinal without exposing IDs to the model");
assert.equal(previewTools.tools.some((item) => item.function.name === "ptpp__downloads__submit"), false, "the model cannot submit downloads");
await previewTools.execute("ptpp__downloads__prepare", {});
assert.deepEqual(s4Calls.at(-1), { capability: "ptpp.downloads.prepare", input: { jobId: "opaque-job-A", resultRefs: ["opaque-result-A"] } }, "preflight resolves the user-selected result locally and submits no download");

const lifecycleQuestion = await createAssistantTools(s4Bridge, { mode: "assist", conversationId: s4ConversationId, prompt: "如何暂停当前搜索任务？" }, "s4-session");
assert(lifecycleQuestion);
assert.equal(lifecycleQuestion.tools.some((item) => item.function.name === "ptpp__search__pause"), false, "questions about lifecycle do not mutate search state");
assert.equal(lifecycleQuestion.tools.some((item) => item.function.name === "ptpp__search__start"), false, "lifecycle questions cannot accidentally start another search");
const lifecycleCommand = await createAssistantTools(s4Bridge, { mode: "assist", conversationId: s4ConversationId, prompt: "请暂停当前搜索任务" }, "s4-session");
assert(lifecycleCommand);
assert.deepEqual(lifecycleCommand.tools.filter((item) => item.function.name.startsWith("ptpp__search__")).map((item) => item.function.name), ["ptpp__search__status", "ptpp__search__results", "ptpp__search__pause"], "only the explicitly requested lifecycle action is exposed");

const otherConversation = await createAssistantTools(s4Bridge, { mode: "assist", conversationId: "e8ce8873-303c-4ae3-bf63-98d12f94f7b4", prompt: "读取搜索状态" }, "s4-session");
assert(otherConversation);
await otherConversation.execute("ptpp__search__status", {});
assert.deepEqual(s4Calls.at(-1).input, {}, "one conversation cannot inherit another conversation's latest job");

const canPause = async () => {
  const tools = await createAssistantTools(s4Bridge, { mode: "assist", conversationId: s4ConversationId, prompt: "请暂停当前搜索任务" });
  return tools?.tools.some((item) => item.function.name === "ptpp__search__pause");
};
releaseSessionWorkflows("s4");
assert.equal(await canPause(), true, "closing another session with a similar ID preserves the active workflow");
for (let i = 0; i < 65; i++) await createAssistantTools(s4Bridge, { mode: "assist" });
assert.equal(await canPause(), true, "unscoped assistant requests never evict resumable workflows");
releaseSessionWorkflows("s4-session");
assert.equal(await canPause(), false, "closing a session immediately releases its search state");
const freshSearch = await createAssistantTools(s4Bridge, { mode: "assist", conversationId: s4ConversationId, prompt: "请搜索 K-On" });
await freshSearch!.execute("ptpp__search__start", { keyword: "K-On" });
assert.equal(await canPause(), true);
pruneExpiredWorkflows(Date.now() + 31 * 60_000);
assert.equal(await canPause(), false, "idle workflows expire even if the associated session is still present");

globalThis.fetch = originalFetch;

assert.equal(
  mergeContinuation("| 站点 | 缺口 |\n|---|---|\n| A | 1 |\n| B |", "| 站点 | 缺口 |\n|---|---|\n| B | 2 |\n\n完成"),
  "| 站点 | 缺口 |\n|---|---|\n| A | 1 |\n| B | 2 |\n\n完成",
  "a continuation that restarts a table drops the repeated header and the truncated row",
);
assert.equal(mergeContinuation("第一段", "第二段"), "第一段\n第二段", "plain continuations are joined unchanged");
assert.deepEqual(
  protectToolResult({ expiresAt: Date.UTC(2026, 11, 6), nextLevel: { expectedAt: Date.UTC(2027, 2, 7) }, uploaded: 4_060_496_441_376 }),
  { expiresAt: "2026-12-06T00:00:00.000Z", nextLevel: { expectedAt: "2027-03-07T00:00:00.000Z" }, uploaded: 4_060_496_441_376 },
  "millisecond timestamps reach the model as ISO dates while byte counts stay numeric",
);

console.log("MCP AI protocol tests passed");
