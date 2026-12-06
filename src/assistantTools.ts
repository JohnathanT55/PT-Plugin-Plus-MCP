import type { AiAssistRequest, CapabilityDescriptor } from "./protocol.js";
import { selectSession, type CapabilityBridge } from "./mcp.js";

const READ_CAPABILITIES = new Set([
  "ptpp.page_context",
  "ptpp.sites.list", "ptpp.user_data.get", "ptpp.downloaders.list", "ptpp.downloaders.status",
  "ptpp.search.status", "ptpp.search.results", "ptpp.signin.status", "ptpp.backups.list", "ptpp.backups.history",
  "ptpp.movies.search", "ptpp.movies.get", "ptpp.movies.recommendations", "ptpp.search.plans",
  "ptpp.settings.get", "ptpp.settings.validate", "ptpp.settings.propose_patch",
]);
const explicitDownloadPreview = (request: AiAssistRequest): boolean => request.mode === "assist" &&
  /(?:预览|预检|检查|核对|准备).{0,30}(?:下载|推送|结果|种子)|(?:下载|推送).{0,30}(?:预览|预检|检查|核对|准备)|(?:download|push).{0,20}(?:preview|preflight|check)/i.test(request.prompt ?? "");
const WORKFLOW_TTL_MS = 30 * 60_000;
const MAX_WORKFLOWS = 64;
type WorkflowState = { jobId?: string; candidateRefs: Array<{ candidateRef: string; title: string; year?: string }>; pendingCandidateQuery?: string; searchResults: Array<{ resultRef: string; title: string; site?: string; size?: number }>; startedAt: number; expiresAt: number; presented?: boolean; presentAttempted?: boolean; presentStatus?: "opened" | "staged"; statusRead?: boolean; resultsRead?: boolean; searchInput?: unknown; pendingSearchChoice?: boolean };
const workflows = new Map<string, WorkflowState>();
function workflowFor(sessionId: string, conversationId?: string): WorkflowState {
  const now = Date.now();
  for (const [key, value] of workflows) if (value.expiresAt <= now) workflows.delete(key);
  const key = `${sessionId}:${conversationId ?? `request-${crypto.randomUUID()}`}`;
  let state = workflows.get(key);
  if (!state) {
    state = { candidateRefs: [], searchResults: [], startedAt: now, expiresAt: now + WORKFLOW_TTL_MS };
    workflows.set(key, state);
    while (workflows.size > MAX_WORKFLOWS) workflows.delete(workflows.keys().next().value!);
  }
  state.expiresAt = now + WORKFLOW_TTL_MS;
  return state;
}

export interface AiTool {
  type: "function";
  function: { name: string; description: string; parameters: Record<string, unknown> };
}
export interface AiTools {
  tools: AiTool[];
  execute(name: string, input: unknown): Promise<unknown>;
  fallbackContext(): Promise<unknown>;
  pendingConfirmations?: Array<Record<string, unknown>>;
  capabilityInventory?: { callable: string[]; registeredOnly: string[] };
  conversationNotes?: string;
  finishSearchWorkflow?(): Promise<{ status?: string; resultCount?: number; presented?: string; error?: string } | undefined>;
}

export function explicitSearchRequested(request: AiAssistRequest): boolean {
  if (request.mode !== "assist") return false;
  const prompt = request.prompt ?? "";
  if (/(不要|无需|别|不用).{0,8}(搜索|查找|搜一下)|\b(?:do not|don't|without)\s+search/i.test(prompt)) return false;
  if (/(?:暂停|继续|恢复|取消|重试|pause|resume|cancel|retry).{0,15}(?:搜索|任务|search|job)/i.test(prompt)) return false;
  const queryIntent = prompt.replace(/(?:搜索|检索)结果|\bsearch\s+results\b/gi, "");
  return /搜索|搜一下|搜一搜|帮.{0,8}找|查找|\bsearch\b|\bfind\b/i.test(queryIntent);
}

function presentationRequested(request: AiAssistRequest): boolean {
  return request.mode === "assist" && /(?:展示|显示|打开|看看|查看).{0,12}(?:搜索|检索|结果)|(?:show|open|display).{0,20}(?:search|results)/i.test(request.prompt ?? "");
}
function presentationSuppressed(request: AiAssistRequest): boolean {
  return /(?:不要|无需|别|不用).{0,8}(?:展示|打开|跳转|显示)|\b(?:do not|don't|without)\s+(?:show|open|display)/i.test(request.prompt ?? "");
}

const secretKey = /^(?:cookie|cookies|passkey|password|passwd|token|secret|authorization|api[_-]?key|username|userName|userId|email|address|url|baseUrl|host|hostname|headers|trueUploaded|trueDownloaded|sessionId|conversationId|presentationId|jobId|candidateRef|resultRef|resultRefs|missingRefs|requestId|confirmationId|executionCapability|executionInput)$/i;

// Millisecond timestamps are converted so the model reports dates, not raw epoch numbers.
const epochKey = /^(?:expiresAt|expectedAt|createdAt|updatedAt|joinedAt|startedAt|finishedAt|completedAt|lastAttemptAt|lastSuccessAt|nextRunAt)$/;

/** Preserve business fields, including all requirements/unmet values. */
export function protectToolResult(value: unknown, depth = 0): unknown {
  if (depth > 16) return undefined;
  if (typeof value === "string") return value.replace(/https?:\/\/[^\s<>"']+/gi, "[link omitted]").replace(/\b(?:sk-[A-Za-z0-9_-]{16,}|(?:Bearer\s+)[A-Za-z0-9._-]{8,})/gi, "[credential omitted]");
  if (Array.isArray(value)) return value.map((item) => protectToolResult(item, depth + 1));
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).filter(([key]) => !secretKey.test(key)).map(([key, item]) => [key, epochKey.test(key) && typeof item === "number" && item > 1e12 && item < 1e14 ? new Date(item).toISOString() : protectToolResult(item, depth + 1)]));
  return value;
}

export async function createAssistantTools(bridge: CapabilityBridge, request: AiAssistRequest, sessionId?: string): Promise<AiTools | undefined> {
  if (request.mode === "test" || request.mode === "search-draft") return undefined;
  const session = await selectSession(bridge, sessionId);
  const workflow = workflowFor(session.sessionId, request.conversationId);
  const stopSearchIntent = /(?:不要|无需|别|不用|先不).{0,8}(?:搜索|搜|查找)|\b(?:do not|don't|without)\s+search/i.test(request.prompt ?? "");
  const exactCandidateChoices = workflow.candidateRefs.filter((candidate) => candidate.title.length >= 3 && (request.prompt ?? "").toLocaleLowerCase().includes(candidate.title.toLocaleLowerCase()));
  const choiceOrdinal = (request.prompt ?? "").match(/(?:第\s*([1-9])\s*(?:个|项|部)|\b([1-9])(?:st|nd|rd|th)\b)/i);
  const lastAssistantAskedToChoose = /(?:选择|选一个|哪一部|哪个|choose|which one)/i.test(request.history?.at(-1)?.content ?? "");
  const explicitCandidateChoice = exactCandidateChoices.length === 1 ? exactCandidateChoices[0]
    : choiceOrdinal && lastAssistantAskedToChoose ? workflow.candidateRefs[Number(choiceOrdinal[1] ?? choiceOrdinal[2]) - 1] : undefined;
  const shortOrdinalChoice = /^\s*(?:(?:我选|选|选择|就是|用|要)\s*)?(?:第\s*[1-9一二三四五六七八九]\s*(?:个|项|部)|[1-9](?:st|nd|rd|th))\s*[，,。.!！]?\s*$/i.test(request.prompt ?? "");
  if (stopSearchIntent) workflow.pendingSearchChoice = false;
  const pendingSearchFollowup = workflow.pendingSearchChoice === true && !!explicitCandidateChoice && !stopSearchIntent &&
    (shortOrdinalChoice || /(?:帮我|请|继续|开始).{0,8}(?:搜索|搜|查找)|\b(?:search|find)\b/i.test(request.prompt ?? ""));
  const samePendingCandidateQuery = !workflow.pendingCandidateQuery || (request.prompt ?? "").toLocaleLowerCase().includes(workflow.pendingCandidateQuery.toLocaleLowerCase());
  if (workflow.pendingSearchChoice && explicitSearchRequested(request) && !pendingSearchFollowup && !samePendingCandidateQuery) {
    workflow.pendingSearchChoice = false; workflow.candidateRefs = []; workflow.pendingCandidateQuery = undefined;
  }
  const searchIntent = explicitSearchRequested(request) || pendingSearchFollowup;
  const lifecycleVerb = /(?:暂停|pause)/i.test(request.prompt ?? "") ? "pause" : /(?:继续|恢复|resume)/i.test(request.prompt ?? "") ? "resume" : /(?:取消|cancel)/i.test(request.prompt ?? "") ? "cancel" : /(?:重试|retry)/i.test(request.prompt ?? "") ? "retry" : undefined;
  const lifecycleQuestion = /(?:怎么|如何|能否|可以|是否|怎样).{0,10}(?:暂停|继续|恢复|取消|重试)|\b(?:how\s+to|how\s+can\s+i|can\s+i|could\s+you\s+explain)\b/i.test(request.prompt ?? "");
  const lifecycleCommand = /(?:请|帮我|现在)?\s*(?:暂停|继续|恢复|取消|重试)\s*(?:这个|该|当前)?\s*(?:搜索|任务)|(?:搜索|任务).{0,10}(?:暂停|继续|恢复|取消|重试)|\b(?:please\s+)?(?:pause|resume|cancel|retry)\s+(?:this\s+)?(?:search|job)\b/i.test(request.prompt ?? "");
  const lifecycleRequested = !!lifecycleVerb && lifecycleCommand && !lifecycleQuestion && !/(?:不要|无需|别|不用).{0,6}(?:暂停|继续|恢复|取消|重试)|\b(?:do not|don't|without)\s+(?:pause|resume|cancel|retry)/i.test(request.prompt ?? "");
  let searchStartedThisRequest = false;
  const allowed = session.capabilities.filter((item) => {
    if (item.confirmation !== "none") return false;
    return READ_CAPABILITIES.has(item.id) || (item.id === "ptpp.search.start" && searchIntent) ||
      (item.id === "ptpp.search.present" && !presentationSuppressed(request) && (searchIntent || presentationRequested(request))) ||
      (item.id === "ptpp.downloads.prepare" && explicitDownloadPreview(request)) ||
      (lifecycleRequested && !!workflow.jobId && item.id === `ptpp.search.${lifecycleVerb}`);
  });
  const byName = new Map(allowed.map((item) => [item.id.replace(/\./g, "__"), item]));
  const resolveDescriptor = (name: string): CapabilityDescriptor | undefined => {
    const exact = byName.get(name);
    if (exact) return exact;
    // Some OpenAI-compatible models normalize function names by dropping the
    // `ptpp__` namespace. Keep advertised names stable while accepting this
    // harmless alias; the resolved descriptor still comes from the extension
    // registry, so aliases cannot broaden the available operations.
    return byName.get(name.startsWith("ptpp__") ? name : `ptpp__${name}`);
  };
  const pendingConfirmations: Array<Record<string, unknown>> = [];
  let searchCreatedThisRequest = false;
  let requestJobId: string | undefined;
  const rememberSearchRows = (value: unknown) => {
    const items = (value as any)?.items;
    workflow.searchResults = Array.isArray(items) ? items.slice(0, 50).flatMap((item: any) => typeof item?.resultRef === "string" && typeof item?.title === "string"
      ? [{ resultRef: item.resultRef.slice(0, 200), title: item.title.slice(0, 180), ...(typeof item.site === "string" ? { site: item.site.slice(0, 80) } : {}), ...(typeof item.size === "number" ? { size: item.size } : {}) }]
      : []) : [];
  };
  const run = async (descriptor: CapabilityDescriptor, input: unknown) => {
    let effectiveInput = input;
    if (descriptor.id === "ptpp.page_context" && input && typeof input === "object" && !Array.isArray(input)) {
      const value = input as Record<string, unknown>;
      const context = request.context;
      effectiveInput = {
        ...value,
        ...(!value.page && context?.page ? { page: context.page } : {}),
        ...(!value.instanceId && context?.pageInstanceId && (!value.page || value.page === context.page)
          ? { instanceId: context.pageInstanceId } : {}),
      };
    }
    if (["ptpp.search.status", "ptpp.search.results", "ptpp.search.present", "ptpp.search.pause", "ptpp.search.resume", "ptpp.search.cancel", "ptpp.search.retry"].includes(descriptor.id) && input && typeof input === "object" && !Array.isArray(input)) {
      // The job reference is bridge-local.  Always replace a model-supplied
      // value when a workflow already has a real job, otherwise a provider can
      // invent an opaque ID from the schema and break the follow-up call.
      if (workflow.jobId) effectiveInput = { ...(input as Record<string, unknown>), jobId: workflow.jobId };
    }
    if (descriptor.id === "ptpp.search.start" && input && typeof input === "object" && !Array.isArray(input) && explicitCandidateChoice && (pendingSearchFollowup || explicitSearchRequested(request))) {
      const next: Record<string, unknown> = { ...(input as Record<string, unknown>), candidateRef: explicitCandidateChoice.candidateRef };
      delete next.keyword;
      effectiveInput = next;
    }
    if (descriptor.id === "ptpp.downloads.prepare" && explicitDownloadPreview(request) && input && typeof input === "object" && !Array.isArray(input)) {
      const prompt = request.prompt ?? "";
      if (workflow.jobId && !workflow.searchResults.length) {
        const resultsCapability = session.capabilities.find((item) => item.id === "ptpp.search.results" && item.confirmation === "none");
        if (resultsCapability) {
          const current = await bridge.enqueueToolRequest(session.sessionId, { capability: resultsCapability.id, input: { jobId: workflow.jobId, offset: 0, limit: 50 } });
          if (current.ok) rememberSearchRows(current.result);
        }
      }
      const exact = workflow.searchResults.filter((item) => item.title.length >= 3 && prompt.toLocaleLowerCase().includes(item.title.toLocaleLowerCase()));
      const ordinal = prompt.match(/(?:第\s*([1-9一二三四五六七八九])\s*(?:个|项|条|个结果|项结果|条结果)|\b([1-9])(?:st|nd|rd|th)\b)/i);
      const ordinalValue = ordinal ? (Number(ordinal[1] ?? ordinal[2]) || "一二三四五六七八九".indexOf(ordinal[1]) + 1) : undefined;
      const selected = exact.length === 1 ? exact : ordinalValue ? workflow.searchResults.slice(ordinalValue - 1, ordinalValue) : workflow.searchResults.length === 1 ? workflow.searchResults : [];
      if (!workflow.jobId || !selected.length) return { ok: false, error: { code: "result_selection_required", message: "No unique current search result was explicitly selected for preflight. Ask the user to specify a result; no download was submitted." } };
      effectiveInput = { ...(input as Record<string, unknown>), jobId: workflow.jobId, resultRefs: selected.map((item) => item.resultRef) };
    }
    if (descriptor.id === "ptpp.search.start" && workflow.pendingSearchChoice && !pendingSearchFollowup) {
      return { ok: false, error: { code: "movie_candidate_choice_required", message: "Multiple movie candidates were found for the requested search. Ask the user to choose one; do not guess and do not start a keyword search yet." } };
    }
    if (descriptor.id === "ptpp.search.start" && searchStartedThisRequest) return { ok: false, error: { code: "duplicate_search_start", message: "A search has already been started in this assistant turn; use its jobId to read status/results instead of starting another." } };
    const result = await bridge.enqueueToolRequest(session.sessionId, { capability: descriptor.id, input: effectiveInput });
    if (result.ok && descriptor.id === "ptpp.search.start" && result.result && typeof result.result === "object" && typeof (result.result as any).jobId === "string") {
      searchStartedThisRequest = true;
      searchCreatedThisRequest = true;
      workflow.jobId = (result.result as any).jobId;
      requestJobId = workflow.jobId;
      workflow.startedAt = Date.now(); workflow.presented = false; workflow.presentAttempted = false; workflow.presentStatus = undefined; workflow.statusRead = false; workflow.resultsRead = false;
      workflow.searchInput = effectiveInput;
      workflow.pendingSearchChoice = false;
      workflow.searchResults = [];
    }
    if (result.ok && (descriptor.id === "ptpp.movies.search" || descriptor.id === "ptpp.movies.recommendations")) {
      const root = result.result as any;
      const items = Array.isArray(root?.items) ? root.items : Array.isArray(root) ? root : [];
      workflow.candidateRefs = items.slice(0, 20).flatMap((item: any) => typeof item?.candidateRef === "string" && typeof item?.title === "string"
        ? [{ candidateRef: item.candidateRef.slice(0, 200), title: item.title.slice(0, 180), ...(typeof item.year === "string" ? { year: item.year.slice(0, 20) } : {}) }]
        : []);
      workflow.pendingSearchChoice = explicitSearchRequested(request) && items.length > 1;
      workflow.pendingCandidateQuery = typeof (input as any)?.query === "string" ? (input as any).query.slice(0, 240) : undefined;
    }
    if (result.ok && descriptor.id === "ptpp.search.status") workflow.statusRead = true;
    if (result.ok && descriptor.id === "ptpp.search.results") workflow.resultsRead = true;
    if (result.ok && descriptor.id === "ptpp.search.results") rememberSearchRows(result.result);
    if (descriptor.id === "ptpp.search.present") workflow.presentAttempted = true;
    if (result.ok && descriptor.id === "ptpp.search.present") {
      const status = (result.result as any)?.status;
      if (status === "opened" || status === "staged") { workflow.presented = true; workflow.presentStatus = status; }
    }
    if (result.ok && descriptor.id === "ptpp.search.retry" && typeof (result.result as any)?.job?.jobId === "string") {
      searchCreatedThisRequest = true;
      workflow.jobId = (result.result as any).job.jobId;
      requestJobId = workflow.jobId;
      workflow.presented = false; workflow.presentAttempted = false; workflow.presentStatus = undefined; workflow.statusRead = false; workflow.resultsRead = false;
    }
    if (result.ok && result.result && typeof result.result === "object") {
      const proposal = result.result as Record<string, unknown>;
      if (proposal.status === "proposal" && typeof proposal.confirmationId === "string") {
        const execution = session.capabilities.find((item) => item.id === proposal.executionCapability &&
          item.id === "ptpp.settings.apply_patch" && item.confirmation === "required");
        if (!execution) return { ok: false, error: { code: "confirmation_unavailable", message: "A preview was created, but the extension has no matching confirmation execution capability. No settings were saved." } };
        const proposalInput = input && typeof input === "object" && !Array.isArray(input)
          ? (Array.isArray((input as any).changes)
            ? { changes: (input as any).changes }
            : (input as any).patch && typeof (input as any).patch === "object"
              ? { changes: Object.entries((input as any).patch).map(([path, value]) => ({ path, value })) }
              : { changes: [] })
          : { changes: [] };
        pendingConfirmations.push({
          confirmationId: proposal.confirmationId,
          capability: execution.id,
          summary: typeof proposal.summary === "string" ? proposal.summary : "确认设置修改",
          diff: Array.isArray(proposal.changes) ? proposal.changes : [],
          expiresAt: typeof proposal.expiresAt === "number" ? proposal.expiresAt : undefined,
          input: proposal.executionInput && typeof proposal.executionInput === "object" && !Array.isArray(proposal.executionInput)
            ? proposal.executionInput : proposalInput,
        });
        return protectToolResult(result);
      }
    }
    return protectToolResult(result);
  };
  return {
    capabilityInventory: {
      callable: allowed.map((item) => item.id),
      registeredOnly: session.capabilities.filter((item) => !allowed.some((allowedItem) => allowedItem.id === item.id)).map((item) => item.id),
    },
    tools: [...byName].map(([name, descriptor]) => ({ type: "function", function: {
      name,
      description: descriptor.description + (descriptor.id === "ptpp.downloads.prepare" ? " For explicit preview requests, refer to a result by its visible title or ordinal; the bridge resolves the current reference locally. This is read-only and never submits a download." : ""),
      parameters: descriptor.inputSchema?.type
        ? ((["ptpp.search.status", "ptpp.search.results", "ptpp.search.present", "ptpp.search.pause", "ptpp.search.resume", "ptpp.search.cancel", "ptpp.search.retry", "ptpp.downloads.prepare"].includes(descriptor.id))
          ? { ...descriptor.inputSchema, required: [] }
          : descriptor.inputSchema)
        : { type: "object", properties: {} },
    } })),
    // Workflow IDs and result metadata stay inside this local bridge. The model
    // sees only the user's visible conversation and receives explicit refs only
    // as the result of a capability call it requested.
    conversationNotes: undefined,
    finishSearchWorkflow: async () => {
      const jobId = requestJobId;
      if (!jobId || !searchCreatedThisRequest || !searchIntent) return undefined;
      const invoke = async (id: string, input: Record<string, unknown>) => {
        const item = session.capabilities.find((capability) => capability.id === id && capability.confirmation === "none");
        if (!item) throw new Error(`capability unavailable: ${id}`);
        const response = await bridge.enqueueToolRequest(session.sessionId, { capability: id, input });
        if (!response.ok) throw new Error(response.error?.message ?? "capability failed");
        return response.result as Record<string, any> | undefined;
      };
      let status: string | undefined;
      let resultCount: number | undefined;
      try {
        const statusResult = await invoke("ptpp.search.status", { jobId });
        status = typeof statusResult?.status === "string" ? statusResult.status : undefined;
        resultCount = typeof statusResult?.resultCount === "number" ? statusResult.resultCount : undefined;
        let results = await invoke("ptpp.search.results", { jobId, offset: 0, limit: 20 });
        if (typeof results?.total === "number") resultCount = results.total;
        rememberSearchRows(results);
        for (let attempt = 0; status === "running" && resultCount === 0 && attempt < 2; attempt++) {
          await new Promise((resolve) => setTimeout(resolve, 300));
          const nextStatus = await invoke("ptpp.search.status", { jobId });
          status = typeof nextStatus?.status === "string" ? nextStatus.status : status;
          if (typeof nextStatus?.resultCount === "number") resultCount = nextStatus.resultCount;
          results = await invoke("ptpp.search.results", { jobId, offset: 0, limit: 20 });
          if (typeof results?.total === "number") resultCount = results.total;
          rememberSearchRows(results);
        }
        const avoidPresent = presentationSuppressed(request);
        // Do not open an empty or failed search in the results page. A pending
        // job may be presented only when rows already exist; completed/partial
        // jobs require at least one row, otherwise report the terminal state.
        const canPresent = (resultCount ?? 0) > 0 && (status === "running" || status === "completed" || status === "partial");
        if (!workflow.presented && !avoidPresent && canPresent) {
          const started = workflow.searchInput && typeof workflow.searchInput === "object" ? workflow.searchInput as Record<string, any> : {};
          const output = await invoke("ptpp.search.present", { jobId, ...(started.filters ? { filters: started.filters } : {}), ...(started.sort ? { sort: started.sort } : {}) });
          const presented = output?.status === "staged" ? "staged" : output?.status === "opened" ? "opened" : undefined;
          if (presented) { workflow.presented = true; workflow.presentStatus = presented; }
          return { status, resultCount, ...(presented ? { presented } : {}) };
        }
        return { status, ...(resultCount !== undefined ? { resultCount } : {}), ...(workflow.presented ? { presented: "already_presented" } : {}), ...((resultCount ?? 0) === 0 ? { empty: true } : {}) };
      } catch {
        return { ...(status ? { status } : {}), ...(resultCount !== undefined ? { resultCount } : {}), ...(workflow.presentStatus ? { presented: workflow.presentStatus } : {}), error: "Search follow-up failed; do not claim status, results, or presentation succeeded." };
      }
    },
    execute: async (name, input) => {
      const descriptor = resolveDescriptor(name);
      if (!descriptor) return { ok: false, error: { code: "unsupported_tool", message: "This operation is not permitted in this conversation" } };
      if (!input || typeof input !== "object" || Array.isArray(input)) return { ok: false, error: { code: "invalid_input", message: "Tool arguments must be an object" } };
      try { return await run(descriptor, input); }
      catch { return { ok: false, error: { code: "tool_failed", message: "PTPP capability unavailable; no successful result was received" } }; }
    },
    // Providers without function calling can still answer a named/selected
    // site's statistics. No mutation or search is run by this fallback.
    fallbackContext: async () => {
      const sites = allowed.find((item) => item.id === "ptpp.sites.list");
      const data = allowed.find((item) => item.id === "ptpp.user_data.get");
      if (!sites || !data) return { status: "unavailable", reason: "Site data tools are not registered" };
      if (/选中|勾选|\bselected\b/i.test(request.prompt ?? "")) {
        const selected = request.context?.selection;
        if (selected?.source !== "selected" || !selected.siteIds.length) return { status: "unavailable", reason: "No explicit selected sites were provided. Do not substitute all sites." };
        return { status: "read_only_fallback", scope: "selected", data: await run(data, { siteIds: selected.siteIds, limit: 100 }), searchExecuted: false };
      }
      const listing = await run(sites, { limit: 100 }) as { ok: boolean; result?: { items?: Array<Record<string, unknown>> } };
      const scopeText = `${request.prompt ?? ""} ${(request.context?.siteSummary ?? []).map((item) => item.site).join(" ")}`.toLowerCase();
      const selected = (listing.result?.items ?? []).filter((item) => [item.siteId, item.name, item.siteName].some((value) => typeof value === "string" && value.length > 1 && scopeText.includes(value.toLowerCase()))).map((item) => item.siteId).filter((id): id is string => typeof id === "string");
      if (!selected.length) return { status: "unavailable", reason: "Provider does not support tools; no explicit site scope was identified. No search was executed." };
      return { status: "read_only_fallback", data: await run(data, { siteIds: selected, limit: 100 }), searchExecuted: false };
    },
    pendingConfirmations,
  };
}
