import type { MeetingAdvice, MemberRole, NoteKind, ProjectCard, TeamProject } from '../types/project';
import type { AuditPage, OrgInfo, NoteHistory, ProjectAnswer, QAJob, BotPreview } from '../types/project';
import {
  ActiveStatusResponse,
  AdminUserUpdatePayload,
  AgentCreateRequest,
  AgentListResponse,
  AgentProfileItem,
  AuthResponse,
  ChangePasswordPayload,
  ChatContextType,
  ChatCommitMessageResponse,
  ChatSendAttachment,
  ChatSendResponse,
  ChatSessionDetail,
  ChatSessionListResponse,
  ChatToolResultResponse,
  CreateReviewPayload,
  DashboardData,
  DecomposeResponse,
  Deployment,
  DeploymentEnv,
  DeploymentListResponse,
  FixPromptResponse,
  IssueAutoFixApplyResponse,
  IssueAutoFixResponse,
  IssueAutoFixReviewRequest,
  IssueBulkUpdateResponse,
  IssueCategory,
  IssueListResponse,
  IssueSeverity,
  IssueStatus,
  AdvanceStageResponse,
  GateReport,
  KnowledgeCreatePayload,
  KnowledgeItem,
  KnowledgeListResponse,
  KnowledgeType,
  KnowledgeUpdatePayload,
  LLMProvider,
  NotificationClearReadResponse,
  NotificationDeleteResponse,
  NotificationListResponse,
  NotificationReadAllResponse,
  PipelineAutoFlowResponse,
  PipelineSubmitPRResponse,
  PipelineSubmitReviewResponse,
  RollbackResponse,
  LLMProviderActiveResponse,
  LLMProviderCreatePayload,
  LLMProviderListResponse,
  LLMProviderPayload,
  LLMProviderTestResponse,
  LoginAuditListResponse,
  LoginPayload,
  ManualReviewRequest,
  MarketInstallListResponse,
  MarketInstallResponse,
  MarketListResponse,
  MarketPluginDetail,
  MarketSearchResponse,
  MarketSort,
  MarketUninstallResponse,
  OpsInsightResponse,
  OpsOverviewData,
  RegisterPayload,
  RequirementDetail,
  RequirementListResponse,
  RequirementPriority,
  RequirementStatus,
  RequirementTask,
  EvalCase,
  EvalCaseListResponse,
  EvalLeaderboardResponse,
  EvalRun,
  VerificationOptions,
  EvalRunListResponse,
  EvalStats,
  ReviewDetail,
  ReviewDeleteResponse,
  ReviewListResponse,
  ReviewStatus,
  ReviewSummary,
  ReviewVerdict,
  SddDocument,
  SddDocumentConvertResponse,
  SddDocumentListResponse,
  SddDocumentSection,
  SddTemplate,
  SddTemplateListResponse,
  SddTemplateSection,
  SseCompletedPayload,
  TaskAutoHealResponse,
  SseFailedPayload,
  SseReviewEvent,
  SseStagePayload,
  Skill,
  SkillCategory,
  SkillCreatePayload,
  SkillEvolutionLogListResponse,
  SkillEvolutionSummary,
  SkillExportBundle,
  SkillExportItem,
  SkillImportResponse,
  SkillListResponse,
  SkillPayload,
  StatsData,
  TerminalCommandAuditListResponse,
  TerminalCommandRunResult,
  TerminalExplainResult,
  TerminalHost,
  TerminalHostListResponse,
  TerminalHostPayload,
  TerminalHostTestResponse,
  TerminalHostUpdatePayload,
  TerminalPlan,
  TerminalPlanRunResult,
  TerminalSnippet,
  TerminalSnippetListResponse,
  TerminalSnippetPayload,
  TerminalSuggestResult,
  UpdateIssueStatusResponse,
  UpdateMePayload,
  UsageDashboardData,
  PromptInsight,
  PromptInsightAdoptResponse,
  PromptInsightListResponse,
  BackupListResponse,
  BackupRunResponse,
  InlineCompletePayload,
  InlineCompleteResult,
  CodebaseReindexResult,
  CodebaseSearchResult,
  BuilderWriteResult,
  ComposePayload,
  ComposeResult,
  ProjectRulesResult,
  ReportGeneratePayload,
  ReportGenerateResponse,
  ReportItem,
  ReportListResponse,
  MyTaskListResponse,
  NextStepListResponse,
  InstructionItem,
  InstructionListResponse,
  InstructionCreatePayload,
  InstructionUpdatePayload,
  TaskUpdatePayload,
  User,
  ViewMode,
  WorkspaceActionType,
  WorkspaceAnalyzeResult,
  WorkspaceAssistResult,
  WorkspaceFile,
  HandoffDetail,
  HandoffList,
  HandoffWrite,
  WorkspaceFileBatchPayload,
  WorkspaceFileBatchResponse,
  WorkspaceFileListResponse,
  WorkspaceFileReviewResponse,
  WorkspaceImportSlot,
  WorkspaceTaskImportResponse,
} from '../types';
import { generateIdempotencyKey } from './utils';

const TOKEN_KEY = 'argus_token';
const CACHED_USER_KEY = 'argus_cached_user';
const LAST_USERNAME_KEY = 'argus_last_username';

export class ApiError extends Error {
  status: number;
  detail?: unknown;

  constructor(status: number, message: string, detail?: unknown) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.detail = detail;
  }
}

export function getStoredToken(): string | null {
  try {
    return localStorage.getItem(TOKEN_KEY) || sessionStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

export function setStoredToken(token: string, remember = true): void {
  try {
    if (remember) {
      localStorage.setItem(TOKEN_KEY, token);
      sessionStorage.removeItem(TOKEN_KEY);
    } else {
      sessionStorage.setItem(TOKEN_KEY, token);
      localStorage.removeItem(TOKEN_KEY);
    }
  } catch {
    // Ignore storage errors
  }
}

export function clearStoredToken(): void {
  try {
    localStorage.removeItem(TOKEN_KEY);
    sessionStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem(CACHED_USER_KEY);
    sessionStorage.removeItem(CACHED_USER_KEY);
  } catch {
    // Ignore storage errors
  }
}

export function getCachedUser(): User | null {
  try {
    const raw = localStorage.getItem(CACHED_USER_KEY) || sessionStorage.getItem(CACHED_USER_KEY);
    if (!raw) return null;
    return JSON.parse(raw) as User;
  } catch {
    return null;
  }
}

export function setCachedUser(user: User, remember = true): void {
  try {
    const serialized = JSON.stringify(user);
    if (remember) {
      localStorage.setItem(CACHED_USER_KEY, serialized);
      sessionStorage.removeItem(CACHED_USER_KEY);
    } else {
      sessionStorage.setItem(CACHED_USER_KEY, serialized);
      localStorage.removeItem(CACHED_USER_KEY);
    }
    if (user.username) {
      localStorage.setItem(LAST_USERNAME_KEY, user.username);
    }
  } catch {
    // Ignore storage errors
  }
}

export function getLastLoginUsername(): string {
  try {
    return localStorage.getItem(LAST_USERNAME_KEY) || '';
  } catch {
    return '';
  }
}

export function setLastLoginUsername(username: string): void {
  try {
    if (username.trim()) localStorage.setItem(LAST_USERNAME_KEY, username.trim());
  } catch {
    // Ignore storage errors
  }
}

let unauthorizedHandler: (() => void) | null = null;
let forbiddenViewHandler: ((message: string) => void) | null = null;

export function registerUnauthorizedHandler(fn: () => void): () => void {
  unauthorizedHandler = fn;
  return () => {
    if (unauthorizedHandler === fn) {
      unauthorizedHandler = null;
    }
  };
}

export function registerForbiddenViewHandler(fn: (message: string) => void): () => void {
  forbiddenViewHandler = fn;
  return () => {
    if (forbiddenViewHandler === fn) {
      forbiddenViewHandler = null;
    }
  };
}

function buildUrl(
  path: string,
  params?: Record<string, string | number | boolean | undefined | null>,
): string {
  if (!params) return path;
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== '') {
      search.set(key, String(value));
    }
  }
  const qs = search.toString();
  return qs ? `${path}?${qs}` : path;
}

async function extractErrorMessage(res: Response): Promise<{ message: string; detail: unknown }> {
  const fallback = `请求失败 (${res.status})`;
  try {
    const text = await res.text();
    if (!text) return { message: fallback, detail: null };
    try {
      const json = JSON.parse(text) as { detail?: unknown; message?: string };
      if (typeof json.detail === 'string') {
        return { message: json.detail, detail: json.detail };
      }
      if (Array.isArray(json.detail) && json.detail.length > 0) {
        const first = json.detail[0] as { msg?: string };
        return { message: first.msg || fallback, detail: json.detail };
      }
      if (typeof json.message === 'string') {
        return { message: json.message, detail: json };
      }
      return { message: fallback, detail: json };
    } catch {
      return { message: text, detail: text };
    }
  } catch {
    return { message: fallback, detail: null };
  }
}

interface RequestOptions extends RequestInit {
  skipAuthRedirect?: boolean;
  viewAttempt?: ViewMode;
}

export async function request<T>(url: string, options: RequestOptions = {}): Promise<T> {
  const { skipAuthRedirect = false, viewAttempt, headers, ...fetchOptions } = options;
  const token = getStoredToken();

  const mergedHeaders = new Headers(headers);
  if (!mergedHeaders.has('Content-Type') && fetchOptions.body !== undefined) {
    mergedHeaders.set('Content-Type', 'application/json');
  }
  if (token && !mergedHeaders.has('Authorization')) {
    mergedHeaders.set('Authorization', `Bearer ${token}`);
  }

  const res = await fetch(url, {
    ...fetchOptions,
    headers: mergedHeaders,
  });

  if (!res.ok) {
    const { message, detail } = await extractErrorMessage(res);
    if (res.status === 401 && !skipAuthRedirect) {
      clearStoredToken();
      unauthorizedHandler?.();
    } else if (res.status === 403 && viewAttempt === 'admin') {
      forbiddenViewHandler?.(message || '权限不足：仅管理员可访问管理视角');
    }
    throw new ApiError(res.status, message, detail);
  }

  if (res.status === 204) {
    return undefined as T;
  }

  return (await res.json()) as T;
}

export const authApi = {
  register(payload: RegisterPayload): Promise<AuthResponse> {
    return request<AuthResponse>('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify(payload),
      skipAuthRedirect: true,
    });
  },
  login(payload: LoginPayload): Promise<AuthResponse> {
    return request<AuthResponse>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify(payload),
      skipAuthRedirect: true,
    });
  },
  me(): Promise<User> {
    return request<User>('/api/auth/me');
  },
  updateMe(payload: UpdateMePayload): Promise<User> {
    return request<User>('/api/auth/me', {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
  },
  changePassword(payload: ChangePasswordPayload): Promise<{ ok: boolean; message: string }> {
    return request<{ ok: boolean; message: string }>('/api/auth/change-password', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
  loginHistory(limit = 20): Promise<LoginAuditListResponse> {
    return request<LoginAuditListResponse>(`/api/auth/login-history?limit=${limit}`);
  },
};

export interface AdminLoginHistoryFilters {
  username?: string;
  only_failed?: boolean;
  limit?: number;
}

export const adminApi = {
  listUsers(q?: string): Promise<{ items: User[]; total: number }> {
    const url = buildUrl('/api/admin/users', { q, limit: 500 });
    return request<{ items: User[]; total: number }>(url);
  },
  updateUser(userId: string, payload: AdminUserUpdatePayload): Promise<User> {
    return request<User>(`/api/admin/users/${encodeURIComponent(userId)}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
  },
  resetUserPassword(userId: string, newPassword: string): Promise<User> {
    return request<User>(`/api/admin/users/${encodeURIComponent(userId)}/reset-password`, {
      method: 'POST',
      body: JSON.stringify({ new_password: newPassword }),
    });
  },
  loginHistory(filters: AdminLoginHistoryFilters = {}): Promise<LoginAuditListResponse> {
    const params = new URLSearchParams();
    if (filters.username) {
      params.set('username', filters.username);
    }
    if (filters.only_failed) {
      params.set('only_failed', 'true');
    }
    params.set('limit', String(filters.limit ?? 100));
    return request<LoginAuditListResponse>(`/api/admin/login-history?${params.toString()}`);
  },
};

/** Download an authenticated CSV export endpoint as a browser file download. */
async function downloadCsv(path: string, filename: string): Promise<void> {
  const token = getStoredToken();
  const headers: Record<string, string> = {};
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  const res = await fetch(path, { headers });
  if (!res.ok) {
    let message = `导出失败（HTTP ${res.status}）`;
    try {
      const body = (await res.json()) as { detail?: string };
      if (body?.detail) {
        message = body.detail;
      }
    } catch {
      // keep default message
    }
    throw new ApiError(res.status, message);
  }
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  try {
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
  } finally {
    URL.revokeObjectURL(url);
  }
}

export function exportTerminalAuditCsv(view: ViewMode, hostId?: string): Promise<void> {
  const url = buildUrl('/api/terminals/commands/export', { view, host_id: hostId });
  return downloadCsv(url, 'argus-terminal-audit.csv');
}

export function exportLoginAuditCsv(): Promise<void> {
  return downloadCsv('/api/admin/login-history/export', 'argus-login-audit.csv');
}

// ---------------------------------------------------------------------------
// Data backup & export (v0.25.0)
// ---------------------------------------------------------------------------

export const backupApi = {
  list(): Promise<BackupListResponse> {
    return request<BackupListResponse>('/api/admin/backup/list');
  },

  run(): Promise<BackupRunResponse> {
    return request<BackupRunResponse>('/api/admin/backup/run', { method: 'POST' });
  },

  exportJson(): Promise<void> {
    return downloadCsv('/api/admin/backup/export', 'argus-backup.json');
  },
};

export interface ReviewListFilters {
  status?: ReviewStatus | '';
  verdict?: ReviewVerdict | '';
  mine_only?: boolean;
  requirement_id?: string;
  q?: string;
  limit?: number;
  offset?: number;
}

export const reviewsApi = {
  list(view: ViewMode, filters: ReviewListFilters = {}): Promise<ReviewListResponse> {
    const url = buildUrl('/api/reviews', {
      view,
      status: filters.status,
      verdict: filters.verdict,
      mine_only: filters.mine_only,
      requirement_id: filters.requirement_id,
      q: filters.q,
      limit: filters.limit ?? 50,
      offset: filters.offset ?? 0,
    });
    return request<ReviewListResponse>(url, { viewAttempt: view });
  },

  create(view: ViewMode, payload: CreateReviewPayload): Promise<ReviewSummary> {
    const key = payload.idempotency_key?.trim() || generateIdempotencyKey();
    const url = buildUrl('/api/reviews', { view });
    return request<ReviewSummary>(url, {
      method: 'POST',
      viewAttempt: view,
      headers: {
        'Idempotency-Key': key,
      },
      body: JSON.stringify({
        ...payload,
        idempotency_key: key,
      }),
    });
  },

  setMissedIssue(view: ViewMode, id: string, missed: boolean): Promise<{missed_issue_at: string | null}> {
    const url = buildUrl('/api/reviews/' + encodeURIComponent(id) + '/missed-issue', { view });
    return request(url, { method: 'PUT', viewAttempt: view, body: JSON.stringify({ missed }) });
  },

  get(view: ViewMode, id: string): Promise<ReviewDetail> {
    const url = buildUrl(`/api/reviews/${encodeURIComponent(id)}`, { view });
    return request<ReviewDetail>(url, { viewAttempt: view });
  },

  activeStatus(view: ViewMode): Promise<ActiveStatusResponse> {
    const url = buildUrl('/api/reviews/active-status', { view });
    return request<ActiveStatusResponse>(url, { viewAttempt: view });
  },

  remove(view: ViewMode, id: string): Promise<ReviewDeleteResponse> {
    const url = buildUrl(`/api/reviews/${encodeURIComponent(id)}`, { view });
    return request<ReviewDeleteResponse>(url, { method: 'DELETE', viewAttempt: view });
  },

  rerun(view: ViewMode, id: string): Promise<ReviewSummary> {
    const url = buildUrl(`/api/reviews/${encodeURIComponent(id)}/rerun`, { view });
    return request<ReviewSummary>(url, { method: 'POST', viewAttempt: view });
  },

  manualReview(
    view: ViewMode,
    id: string,
    payload: ManualReviewRequest,
  ): Promise<ReviewDetail> {
    const url = buildUrl(`/api/reviews/${encodeURIComponent(id)}/manual-review`, { view });
    return request<ReviewDetail>(url, {
      method: 'POST',
      body: JSON.stringify(payload),
      viewAttempt: view,
    });
  },

  exportMarkdown(view: ViewMode, id: string): Promise<void> {
    const url = buildUrl(`/api/reviews/${encodeURIComponent(id)}/export/markdown`, { view });
    return downloadCsv(url, `review-${id.slice(0, 8)}.md`);
  },
};

export interface IssueListFilters {
  status?: IssueStatus | 'all' | '';
  severity?: IssueSeverity | '';
  category?: IssueCategory | '';
  review_id?: string;
  q?: string;
  limit?: number;
  offset?: number;
}

export const issuesApi = {
  list(view: ViewMode, filters: IssueListFilters = {}): Promise<IssueListResponse> {
    const url = buildUrl('/api/issues', {
      view,
      status: filters.status === 'all' ? '' : filters.status,
      severity: filters.severity,
      category: filters.category,
      review_id: filters.review_id,
      q: filters.q,
      limit: filters.limit,
      offset: filters.offset,
    });
    return request<IssueListResponse>(url, { viewAttempt: view });
  },

  updateStatus(
    view: ViewMode,
    id: string,
    status: IssueStatus,
  ): Promise<UpdateIssueStatusResponse> {
    const url = buildUrl(`/api/issues/${encodeURIComponent(id)}`, { view });
    return request<UpdateIssueStatusResponse>(url, {
      method: 'PATCH',
      viewAttempt: view,
      body: JSON.stringify({ status }),
    });
  },

  generateFixPrompt(view: ViewMode, id: string): Promise<FixPromptResponse> {
    const url = buildUrl(`/api/issues/${encodeURIComponent(id)}/fix-prompt`, { view });
    return request<FixPromptResponse>(url, {
      method: 'POST',
      viewAttempt: view,
    });
  },

  bulkUpdate(view: ViewMode, ids: string[], status: IssueStatus): Promise<IssueBulkUpdateResponse> {
    const url = buildUrl('/api/issues/bulk', { view });
    return request<IssueBulkUpdateResponse>(url, {
      method: 'POST',
      viewAttempt: view,
      body: JSON.stringify({ ids, status }),
    });
  },

  generateAutoFix(view: ViewMode, id: string): Promise<IssueAutoFixResponse> {
    const url = buildUrl(`/api/issues/${encodeURIComponent(id)}/auto-fix`, { view });
    return request<IssueAutoFixResponse>(url, {
      method: 'POST',
      viewAttempt: view,
    });
  },

  getAutoFix(view: ViewMode, id: string): Promise<IssueAutoFixResponse> {
    const url = buildUrl(`/api/issues/${encodeURIComponent(id)}/auto-fix`, { view });
    return request<IssueAutoFixResponse>(url, { viewAttempt: view });
  },

  applyAutoFix(view: ViewMode, id: string): Promise<IssueAutoFixApplyResponse> {
    const url = buildUrl(`/api/issues/${encodeURIComponent(id)}/auto-fix/apply`, { view });
    return request<IssueAutoFixApplyResponse>(url, {
      method: 'POST',
      viewAttempt: view,
    });
  },

  reviewAutoFix(
    view: ViewMode,
    id: string,
    payload: IssueAutoFixReviewRequest,
  ): Promise<IssueAutoFixResponse> {
    const url = buildUrl(`/api/issues/${encodeURIComponent(id)}/auto-fix/review`, { view });
    return request<IssueAutoFixResponse>(url, {
      method: 'POST',
      body: JSON.stringify(payload),
      viewAttempt: view,
    });
  },
};

export const dashboardApi = {
  get(view: ViewMode): Promise<DashboardData> {
    const url = buildUrl('/api/dashboard', { view });
    return request<DashboardData>(url, { viewAttempt: view });
  },
};

export const statsApi = {
  get(view: ViewMode): Promise<StatsData> {
    const url = buildUrl('/api/stats', { view });
    return request<StatsData>(url, { viewAttempt: view });
  },

  usage(view: ViewMode, days: number = 30): Promise<UsageDashboardData> {
    const url = buildUrl('/api/stats/usage', { view, days });
    return request<UsageDashboardData>(url, { viewAttempt: view });
  },
};

// ---------------------------------------------------------------------------
// Chat assistant
// ---------------------------------------------------------------------------

export interface ChatSessionListFilters {
  context_type?: string;
  q?: string;
  limit?: number;
  offset?: number;
}

export const chatApi = {
  listSessions(
    view: ViewMode,
    filters: ChatSessionListFilters = {},
  ): Promise<ChatSessionListResponse> {
    const url = buildUrl('/api/chat/sessions', {
      view,
      context_type: filters.context_type,
      q: filters.q,
      limit: filters.limit ?? 50,
      offset: filters.offset ?? 0,
    });
    return request<ChatSessionListResponse>(url, { viewAttempt: view });
  },

  createSession(
    view: ViewMode,
    payload: {
      title?: string;
      context_type?: ChatContextType;
      review_id?: string;
      issue_id?: string;
    },
  ): Promise<ChatSessionDetail> {
    const url = buildUrl('/api/chat/sessions', { view });
    return request<ChatSessionDetail>(url, {
      method: 'POST',
      viewAttempt: view,
      body: JSON.stringify(payload),
    });
  },

  getSession(view: ViewMode, id: string): Promise<ChatSessionDetail> {
    const url = buildUrl(`/api/chat/sessions/${encodeURIComponent(id)}`, { view });
    return request<ChatSessionDetail>(url, { viewAttempt: view });
  },

  renameSession(view: ViewMode, id: string, title: string): Promise<ChatSessionDetail> {
    const url = buildUrl(`/api/chat/sessions/${encodeURIComponent(id)}`, { view });
    return request<ChatSessionDetail>(url, {
      method: 'PATCH',
      viewAttempt: view,
      body: JSON.stringify({ title }),
    });
  },

  deleteSession(view: ViewMode, id: string): Promise<{ deleted: boolean; id: string }> {
    const url = buildUrl(`/api/chat/sessions/${encodeURIComponent(id)}`, { view });
    return request<{ deleted: boolean; id: string }>(url, {
      method: 'DELETE',
      viewAttempt: view,
    });
  },

  sendMessage(
    view: ViewMode,
    id: string,
    content: string,
    fileId?: string,
    agent?: boolean,
    tools?: string[],
    agentKey?: string,
    attachments?: ChatSendAttachment[],
    useCodebase?: boolean,
    providerId?: string | null,
  ): Promise<ChatSendResponse> {
    const url = buildUrl(`/api/chat/sessions/${encodeURIComponent(id)}/messages`, { view });
    return request<ChatSendResponse>(url, {
      method: 'POST',
      viewAttempt: view,
      body: JSON.stringify({
        content,
        file_id: fileId ?? null,
        agent: agent ?? false,
        tools: tools ?? [],
        agent_key: agentKey ?? null,
        attachments: attachments ?? [],
        use_codebase: useCodebase ?? false,
        provider_id: providerId ?? null,
      }),
    });
  },

  sendToolResult(
    view: ViewMode,
    id: string,
    payload: {
      assistant_message_id: string;
      tool: string;
      ok: boolean;
      output: string;
      tools?: string[];
    },
  ): Promise<ChatToolResultResponse> {
    const url = buildUrl(
      `/api/chat/sessions/${encodeURIComponent(id)}/tools/result`,
      { view },
    );
    return request<ChatToolResultResponse>(url, {
      method: 'POST',
      viewAttempt: view,
      body: JSON.stringify({
        assistant_message_id: payload.assistant_message_id,
        tool: payload.tool,
        ok: payload.ok,
        output: payload.output,
        tools: payload.tools ?? [],
      }),
    });
  },

  generateCommitMessage(
    view: ViewMode,
    payload: { diff: string; branch?: string },
  ): Promise<ChatCommitMessageResponse> {
    const url = buildUrl('/api/chat/commit-message', { view });
    return request<ChatCommitMessageResponse>(url, {
      method: 'POST',
      viewAttempt: view,
      body: JSON.stringify({ diff: payload.diff, branch: payload.branch ?? '' }),
    });
  },

  transcribeAudio(
    view: ViewMode,
    payload: {
      audio_base64: string;
      filename?: string;
      mime_type?: string;
      provider_id?: string | null;
      language?: string;
    },
  ): Promise<{
    text: string;
    model: string;
    provider_name: string;
    latency_ms: number;
  }> {
    const url = buildUrl('/api/chat/transcribe', { view });
    return request(url, {
      method: 'POST',
      viewAttempt: view,
      body: JSON.stringify({
        audio_base64: payload.audio_base64,
        filename: payload.filename ?? 'speech.wav',
        mime_type: payload.mime_type ?? 'audio/wav',
        provider_id: payload.provider_id ?? null,
        language: payload.language ?? 'zh',
      }),
    });
  },
};

// ---------------------------------------------------------------------------
// SDD requirements & TDD tasks
// ---------------------------------------------------------------------------

export interface RequirementListFilters {
  status?: string;
  q?: string;
  limit?: number;
  offset?: number;
}

function projectPath(id: string) {
  return `/api/projects/${encodeURIComponent(id)}`;
}

function changeProject(url: string, method: 'POST' | 'PATCH' | 'DELETE' | 'PUT', data?: object) {
  return request<{ ok: boolean }>(url, { method, body: JSON.stringify(data) });
}

export const projectsApi = {
  org: () => request<OrgInfo>('/api/organization'),
  assign: (username: string, path: string) => changeProject('/api/organization', 'PUT', { username, path }),
  archive: (pid: string, enabled: boolean) => changeProject(projectPath(pid) + '/archive?enabled=' + enabled, 'PUT'),
  watch: (pid: string, rid: string, enabled: boolean) =>
    changeProject(projectPath(pid) + '/watch/' + encodeURIComponent(rid) + '?enabled=' + enabled, 'PUT'),
  audit: (pid: string, before = 0) => request<AuditPage>(projectPath(pid) + '/audit?before=' + before),
  jobs: (pid: string) => request<QAJob[]>(projectPath(pid) + '/jobs', { cache: 'no-store' }),
  startJobs: (pid: string, requirements: string[]) => request<{ ids: string[] }>(projectPath(pid) + '/jobs', {
    method: 'POST', body: JSON.stringify({ requirements }),
  }),
  control: (pid: string, jid: string, action: 'pause' | 'resume' | 'cancel') =>
    changeProject(projectPath(pid) + '/jobs/' + encodeURIComponent(jid) + '/' + action, 'POST'),
  history: (pid: string, nid: string) =>
    request<NoteHistory>(projectPath(pid) + '/notes/' + encodeURIComponent(nid) + '/history'),
  revise: (pid: string, note: TeamProject['notes'][number], title: string, body: string) =>
    changeProject(projectPath(pid) + '/notes/' + encodeURIComponent(note.id), 'PUT', { version: note.version, kind: note.kind, title, body }),
  ask: (pid: string, query: string, use_ai: boolean, include_history: boolean) => request<ProjectAnswer>(projectPath(pid) + '/knowledge', {
    method: 'POST', body: JSON.stringify({ query, use_ai, include_history }),
  }),
  preview: (pid: string, channel: string) => request<BotPreview>(projectPath(pid) + '/broadcast', {
    method: 'POST', body: JSON.stringify({ channel }),
  }),
  send: (pid: string, preview: BotPreview) => changeProject(projectPath(pid) + '/broadcast', 'POST',
    { channel: preview.channel, confirm: preview.digest }),
  list: () => request<ProjectCard[]>('/api/projects'),
  sharedWith: (rid: string) => request<Pick<ProjectCard, 'id' | 'name' | 'members'>[]>(
    '/api/projects/shared/' + encodeURIComponent(rid), { cache: 'no-store' },
  ),
  create: (name: string, summary: string) => request<{ id: string }>('/api/projects', {
    method: 'POST', body: JSON.stringify({ name, summary }),
  }),
  get: (id: string) => request<TeamProject>(projectPath(id), { cache: 'no-store' }),
  advice: (id: string) => request<MeetingAdvice>(projectPath(id) + '/advice', { method: 'POST' }),
  add: (id: string, username: string, role: MemberRole) =>
    changeProject(projectPath(id) + '/members', 'POST', { username, role }),
  role: (id: string, uid: string, role: MemberRole) =>
    changeProject(projectPath(id) + '/members/' + encodeURIComponent(uid), 'PATCH', { role }),
  remove: (id: string, uid: string) => changeProject(projectPath(id) + '/members/' + encodeURIComponent(uid), 'DELETE'),
  transfer: (id: string, uid: string) => changeProject(projectPath(id) + '/transfer/' + encodeURIComponent(uid), 'POST'),
  share: (id: string, rid: string, enabled: boolean) =>
    changeProject(projectPath(id) + '/requirements/' + encodeURIComponent(rid), enabled ? 'POST' : 'DELETE'),
  publish: (id: string, kind: NoteKind, title: string, body: string) =>
    changeProject(projectPath(id) + '/notes', 'POST', { kind, title, body }),
  deleteNote: (id: string, nid: string) => changeProject(projectPath(id) + '/notes/' + encodeURIComponent(nid), 'DELETE'),
};

export const handoffsApi = {
  list(role: string, state: string, q: string, offset: number, limit: number) {
    return request<HandoffList>(buildUrl('/api/handoffs', { role, state: state || undefined, q, offset, limit }));
  },
  detail(id: string) {
    return request<HandoffDetail>(`/api/handoffs/${encodeURIComponent(id)}`);
  },
  record(id: string, payload: HandoffWrite) {
    return request<HandoffDetail>(`/api/handoffs/${encodeURIComponent(id)}/events`, {
      method: 'POST', body: JSON.stringify(payload),
    });
  },
};

export const requirementsApi = {
  list(
    view: ViewMode,
    filters: RequirementListFilters = {},
  ): Promise<RequirementListResponse> {
    const url = buildUrl('/api/requirements', {
      view,
      status: filters.status,
      q: filters.q,
      limit: filters.limit ?? 50,
      offset: filters.offset ?? 0,
    });
    return request<RequirementListResponse>(url, { viewAttempt: view });
  },

  create(
    view: ViewMode,
    payload: {
      title: string;
      description?: string;
      priority?: RequirementPriority;
      language?: string;
    },
  ): Promise<RequirementDetail> {
    const url = buildUrl('/api/requirements', { view });
    return request<RequirementDetail>(url, {
      method: 'POST',
      viewAttempt: view,
      body: JSON.stringify(payload),
    });
  },

  get(view: ViewMode, id: string): Promise<RequirementDetail> {
    const url = buildUrl(`/api/requirements/${encodeURIComponent(id)}`, { view });
    return request<RequirementDetail>(url, { viewAttempt: view });
  },

  traceability(view: ViewMode, id: string): Promise<RequirementTraceabilityResponse> {
    const url = buildUrl(`/api/requirements/${encodeURIComponent(id)}/traceability`, { view });
    return request<RequirementTraceabilityResponse>(url, { viewAttempt: view });
  },

  update(
    view: ViewMode,
    id: string,
    payload: Partial<{
      title: string;
      description: string;
      priority: RequirementPriority;
      status: RequirementStatus;
    }>,
  ): Promise<RequirementDetail> {
    const url = buildUrl(`/api/requirements/${encodeURIComponent(id)}`, { view });
    return request<RequirementDetail>(url, {
      method: 'PATCH',
      viewAttempt: view,
      body: JSON.stringify(payload),
    });
  },

  delete(view: ViewMode, id: string): Promise<void> {
    const url = buildUrl(`/api/requirements/${encodeURIComponent(id)}`, { view });
    return request<void>(url, { method: 'DELETE', viewAttempt: view });
  },

  decompose(view: ViewMode, id: string): Promise<DecomposeResponse> {
    const url = buildUrl(`/api/requirements/${encodeURIComponent(id)}/decompose`, { view });
    return request<DecomposeResponse>(url, {
      method: 'POST',
      viewAttempt: view,
    });
  },

  getTask(view: ViewMode, taskId: string): Promise<RequirementTask> {
    const url = buildUrl(`/api/requirements/tasks/${encodeURIComponent(taskId)}`, { view });
    return request<RequirementTask>(url, { viewAttempt: view });
  },

  updateTask(view: ViewMode, taskId: string, payload: TaskUpdatePayload): Promise<RequirementTask> {
    const url = buildUrl(`/api/requirements/tasks/${encodeURIComponent(taskId)}`, { view });
    return request<RequirementTask>(url, {
      method: 'PATCH',
      viewAttempt: view,
      body: JSON.stringify(payload),
    });
  },

  myTasks(view: ViewMode, includeDone?: boolean): Promise<MyTaskListResponse> {
    const url = buildUrl('/api/requirements/my-tasks', { view, include_done: includeDone });
    return request<MyTaskListResponse>(url, { viewAttempt: view });
  },

  // v0.26.0 智能下一步（Trae 平替）：确定性建议链
  nextSteps(view: ViewMode, id: string): Promise<NextStepListResponse> {
    const url = buildUrl(`/api/requirements/${encodeURIComponent(id)}/next-steps`, { view });
    return request<NextStepListResponse>(url, { viewAttempt: view });
  },

  generateTaskTests(view: ViewMode, taskId: string): Promise<RequirementTask> {
    const url = buildUrl(`/api/requirements/tasks/${encodeURIComponent(taskId)}/generate-tests`, {
      view,
    });
    return request<RequirementTask>(url, { method: 'POST', viewAttempt: view });
  },

  generateTaskCode(view: ViewMode, taskId: string): Promise<RequirementTask> {
    const url = buildUrl(`/api/requirements/tasks/${encodeURIComponent(taskId)}/generate-code`, {
      view,
    });
    return request<RequirementTask>(url, { method: 'POST', viewAttempt: view });
  },

  runTaskTests(view: ViewMode, taskId: string): Promise<RequirementTask> {
    const url = buildUrl(`/api/requirements/tasks/${encodeURIComponent(taskId)}/run-tests`, {
      view,
    });
    return request<RequirementTask>(url, { method: 'POST', viewAttempt: view });
  },

  autoHealTask(view: ViewMode, taskId: string): Promise<TaskAutoHealResponse> {
    const url = buildUrl(`/api/requirements/tasks/${encodeURIComponent(taskId)}/auto-heal`, {
      view,
    });
    return request<TaskAutoHealResponse>(url, { method: 'POST', viewAttempt: view });
  },

  // -- pipeline stage / release gate / versioned release --

  getGate(view: ViewMode, id: string): Promise<GateReport> {
    const url = buildUrl(`/api/requirements/${encodeURIComponent(id)}/pipeline/gate`, { view });
    return request<GateReport>(url, { viewAttempt: view });
  },

  advanceStage(view: ViewMode, id: string): Promise<AdvanceStageResponse> {
    const url = buildUrl(`/api/requirements/${encodeURIComponent(id)}/pipeline/advance`, { view });
    return request<AdvanceStageResponse>(url, { method: 'POST', viewAttempt: view });
  },

  submitReview(view: ViewMode, id: string): Promise<PipelineSubmitReviewResponse> {
    const url = buildUrl(`/api/requirements/${encodeURIComponent(id)}/pipeline/submit-review`, {
      view,
    });
    return request<PipelineSubmitReviewResponse>(url, { method: 'POST', viewAttempt: view });
  },

  submitPr(
    view: ViewMode,
    id: string,
    payload: { repo: string; base_branch?: string; token?: string },
  ): Promise<PipelineSubmitPRResponse> {
    const url = buildUrl(`/api/requirements/${encodeURIComponent(id)}/pipeline/submit-pr`, {
      view,
    });
    return request<PipelineSubmitPRResponse>(url, {
      method: 'POST',
      viewAttempt: view,
      body: JSON.stringify(payload),
    });
  },

  release(
    view: ViewMode,
    id: string,
    payload: { environment?: DeploymentEnv; host_id?: string } = {},
  ): Promise<Deployment> {
    const url = buildUrl(`/api/requirements/${encodeURIComponent(id)}/pipeline/release`, { view });
    return request<Deployment>(url, {
      method: 'POST',
      viewAttempt: view,
      body: JSON.stringify(payload),
    });
  },

  runAuto(view: ViewMode, id: string): Promise<PipelineAutoFlowResponse> {
    const url = buildUrl(`/api/requirements/${encodeURIComponent(id)}/pipeline/auto`, { view });
    return request<PipelineAutoFlowResponse>(url, { method: 'POST', viewAttempt: view });
  },
};

// ---------------------------------------------------------------------------
// SDD requirement factory (templates + keyword-generated documents)
// ---------------------------------------------------------------------------

export const sddApi = {
  listTemplates(view: ViewMode): Promise<SddTemplateListResponse> {
    const url = buildUrl('/api/sdd/templates', { view });
    return request<SddTemplateListResponse>(url, { viewAttempt: view });
  },

  createTemplate(
    view: ViewMode,
    payload: { name: string; description?: string; sections: SddTemplateSection[] },
  ): Promise<SddTemplate> {
    const url = buildUrl('/api/sdd/templates', { view });
    return request<SddTemplate>(url, {
      method: 'POST',
      viewAttempt: view,
      body: JSON.stringify(payload),
    });
  },

  deleteTemplate(view: ViewMode, id: string): Promise<void> {
    const url = buildUrl(`/api/sdd/templates/${encodeURIComponent(id)}`, { view });
    return request<void>(url, { method: 'DELETE', viewAttempt: view });
  },

  listDocuments(view: ViewMode, status?: string): Promise<SddDocumentListResponse> {
    const url = buildUrl('/api/sdd/documents', { view, status });
    return request<SddDocumentListResponse>(url, { viewAttempt: view });
  },

  generateDocument(
    view: ViewMode,
    payload: { template_id: string; keywords: string },
  ): Promise<SddDocument> {
    const url = buildUrl('/api/sdd/documents/generate', { view });
    return request<SddDocument>(url, {
      method: 'POST',
      viewAttempt: view,
      body: JSON.stringify(payload),
    });
  },

  updateDocument(
    view: ViewMode,
    id: string,
    payload: { title?: string; sections?: SddDocumentSection[] },
  ): Promise<SddDocument> {
    const url = buildUrl(`/api/sdd/documents/${encodeURIComponent(id)}`, { view });
    return request<SddDocument>(url, {
      method: 'PATCH',
      viewAttempt: view,
      body: JSON.stringify(payload),
    });
  },

  convertDocument(
    view: ViewMode,
    id: string,
    payload: { priority?: string; language?: string },
  ): Promise<SddDocumentConvertResponse> {
    const url = buildUrl(`/api/sdd/documents/${encodeURIComponent(id)}/convert`, { view });
    return request<SddDocumentConvertResponse>(url, {
      method: 'POST',
      viewAttempt: view,
      body: JSON.stringify(payload),
    });
  },
};

// ---------------------------------------------------------------------------
// Model arena (golden eval cases + arena runs + leaderboard)
// ---------------------------------------------------------------------------

export interface EvalRunFilters {
  pipeline?: string;
  quality?: string;
  confirmed?: boolean;
  limit?: number;
  offset?: number;
}

export interface EvalRunCreatePayload {
  verification?: VerificationOptions;
  pipeline: string;
  provider?: { base_url: string; api_key: string; model: string } | null;
  include_unconfirmed?: boolean;
  max_cases?: number;
}

export const evalApi = {
  listCases(view: ViewMode, filters: EvalRunFilters = {}): Promise<EvalCaseListResponse> {
    const url = buildUrl('/api/eval/cases', {
      view,
      pipeline: filters.pipeline,
      quality: filters.quality,
      confirmed: filters.confirmed,
      limit: filters.limit ?? 100,
      offset: filters.offset ?? 0,
    });
    return request<EvalCaseListResponse>(url, { viewAttempt: view });
  },

  confirmCase(view: ViewMode, id: string, confirmed: boolean, reviewed_output?: unknown): Promise<EvalCase> {
    const url = buildUrl(`/api/eval/cases/${encodeURIComponent(id)}/confirm`, { view });
    return request<EvalCase>(url, {
      method: 'PATCH',
      viewAttempt: view,
      body: JSON.stringify({ confirmed, reviewed_output }),
    });
  },

  deleteCase(view: ViewMode, id: string): Promise<void> {
    const url = buildUrl(`/api/eval/cases/${encodeURIComponent(id)}`, { view });
    return request<void>(url, { method: 'DELETE', viewAttempt: view });
  },

  createRun(view: ViewMode, payload: EvalRunCreatePayload): Promise<EvalRun> {
    const url = buildUrl('/api/eval/runs', { view });
    return request<EvalRun>(url, {
      method: 'POST',
      viewAttempt: view,
      body: JSON.stringify(payload),
    });
  },

  listRuns(view: ViewMode, limit = 20): Promise<EvalRunListResponse> {
    const url = buildUrl('/api/eval/runs', { view, limit });
    return request<EvalRunListResponse>(url, { viewAttempt: view });
  },

  leaderboard(view: ViewMode): Promise<EvalLeaderboardResponse> {
    const url = buildUrl('/api/eval/leaderboard', { view });
    return request<EvalLeaderboardResponse>(url, { viewAttempt: view });
  },

  stats(view: ViewMode): Promise<EvalStats> {
    const url = buildUrl('/api/eval/stats', { view });
    return request<EvalStats>(url, { viewAttempt: view });
  },

  exportFintuneJsonl(view: ViewMode, pipeline?: string): Promise<void> {
    const url = buildUrl('/api/eval/export', { view, pipeline });
    return downloadCsv(url, `argus-finetune-${pipeline || 'all'}.jsonl`);
  },
};

// ---------------------------------------------------------------------------
// Deployments & ops
// ---------------------------------------------------------------------------

export interface DeploymentListFilters {
  environment?: string;
  status?: string;
  requirement_id?: string;
  q?: string;
  limit?: number;
  offset?: number;
}

export const deploymentsApi = {
  list(view: ViewMode, filters: DeploymentListFilters = {}): Promise<DeploymentListResponse> {
    const url = buildUrl('/api/deployments', {
      view,
      environment: filters.environment,
      status: filters.status,
      requirement_id: filters.requirement_id,
      q: filters.q,
      limit: filters.limit ?? 50,
      offset: filters.offset ?? 0,
    });
    return request<DeploymentListResponse>(url, { viewAttempt: view });
  },

  get(view: ViewMode, id: string): Promise<Deployment> {
    const url = buildUrl(`/api/deployments/${encodeURIComponent(id)}`, { view });
    return request<Deployment>(url, { viewAttempt: view });
  },

  create(
    view: ViewMode,
    payload: {
      title?: string;
      requirement_id?: string;
      host_id?: string;
      environment?: DeploymentEnv;
      version?: string;
    },
  ): Promise<Deployment> {
    const url = buildUrl('/api/deployments', { view });
    return request<Deployment>(url, {
      method: 'POST',
      viewAttempt: view,
      body: JSON.stringify(payload),
    });
  },

  retry(view: ViewMode, id: string): Promise<Deployment> {
    const url = buildUrl(`/api/deployments/${encodeURIComponent(id)}/retry`, { view });
    return request<Deployment>(url, { method: 'POST', viewAttempt: view });
  },

  rollback(view: ViewMode, id: string): Promise<RollbackResponse> {
    const url = buildUrl(`/api/deployments/${encodeURIComponent(id)}/rollback`, { view });
    return request<RollbackResponse>(url, { method: 'POST', viewAttempt: view });
  },
};

// ---------------------------------------------------------------------------
// Team knowledge base
// ---------------------------------------------------------------------------

export interface KnowledgeListFilters {
  type?: KnowledgeType | '';
  include_disabled?: boolean;
  q?: string;
  limit?: number;
  offset?: number;
}

export const knowledgeApi = {
  list(view: ViewMode, filters: KnowledgeListFilters = {}): Promise<KnowledgeListResponse> {
    const url = buildUrl('/api/knowledge', {
      view,
      type: filters.type,
      include_disabled: filters.include_disabled,
      q: filters.q,
      limit: filters.limit ?? 200,
      offset: filters.offset ?? 0,
    });
    return request<KnowledgeListResponse>(url, { viewAttempt: view });
  },

  create(view: ViewMode, payload: KnowledgeCreatePayload): Promise<KnowledgeItem> {
    const url = buildUrl('/api/knowledge', { view });
    return request<KnowledgeItem>(url, {
      method: 'POST',
      viewAttempt: view,
      body: JSON.stringify(payload),
    });
  },

  get(view: ViewMode, id: string): Promise<KnowledgeItem> {
    const url = buildUrl(`/api/knowledge/${encodeURIComponent(id)}`, { view });
    return request<KnowledgeItem>(url, { viewAttempt: view });
  },

  update(view: ViewMode, id: string, payload: KnowledgeUpdatePayload): Promise<KnowledgeItem> {
    const url = buildUrl(`/api/knowledge/${encodeURIComponent(id)}`, { view });
    return request<KnowledgeItem>(url, {
      method: 'PATCH',
      viewAttempt: view,
      body: JSON.stringify(payload),
    });
  },

  remove(view: ViewMode, id: string): Promise<void> {
    const url = buildUrl(`/api/knowledge/${encodeURIComponent(id)}`, { view });
    return request<void>(url, { method: 'DELETE', viewAttempt: view });
  },
};

export interface RequirementTraceabilityStage {
  key: string;
  label: string;
  status: 'pass' | 'fail' | 'in_progress' | 'not_run';
  count: number;
  summary: string;
}

export interface RequirementTraceabilityNode {
  id: string;
  stage: string;
  kind: string;
  title: string;
  status: string;
  detail: string;
  timestamp: string;
  route: string;
}

export interface RequirementTraceabilityResponse {
  requirement_id: string;
  requirement_title: string;
  pipeline_stage: string;
  stages: RequirementTraceabilityStage[];
  timeline: RequirementTraceabilityNode[];
  counts: {
    tasks: number;
    handoffs: number;
    workspace_files: number;
    reviews: number;
    issues_total: number;
    issues_open: number;
    deployments: number;
  };
}

export interface OpsDiagnoseResponse {
  disclaimer: string;
  severity: string;
  summary: string;
  model: string;
  is_fallback: boolean;
  suspected_changes: Array<{
    kind: string;
    id: string;
    title: string;
    status: string;
    score: number;
    match_reason: string;
    detail: string;
    route: string;
    timestamp: string;
  }>;
  root_cause_hypotheses: Array<{
    title: string;
    confidence: string;
    reasoning: string;
    verify_cmd?: string;
  }>;
  verification_commands: string[];
  suggested_patch: string;
  suggested_fix_prompt: string;
  generated_at: string;
}

export interface AgentTraceStep {
  step: number;
  kind: string;
  tool: string;
  target: string;
  ok: boolean;
  summary: string;
  diff_preview: string;
  latency_ms: number;
}

export interface AgentTraceItem {
  id: string;
  session_id: string;
  source: string;
  title: string;
  prompt_preview: string;
  model_used: string;
  is_fallback: boolean;
  steps: AgentTraceStep[];
  decision: 'pending' | 'accepted' | 'rejected' | 'rolled_back';
  feedback_note: string;
  total_tokens: number;
  estimated_cost_usd: number;
  latency_ms: number;
  eval_case_id: string | null;
  created_at: string;
  updated_at: string;
}

export interface AgentTraceSummaryMetrics {
  total: number;
  accepted: number;
  rejected: number;
  rolled_back: number;
  pending: number;
  bad_cases: number;
  acceptance_rate_pct: number | null;
  rollback_rate_pct: number | null;
  avg_latency_ms: number | null;
  total_tokens: number;
  total_cost_usd: number;
}

export const agentTracesApi = {
  create(
    view: ViewMode,
    payload: {
      session_id?: string;
      source?: 'agent' | 'composer' | 'inline-edit' | 'checkpoint-rollback' | 'aiops';
      title: string;
      prompt_preview?: string;
      model_used?: string;
      is_fallback?: boolean;
      steps?: Array<Partial<AgentTraceStep>>;
      decision?: 'pending' | 'accepted' | 'rejected' | 'rolled_back';
      feedback_note?: string;
      total_tokens?: number;
      estimated_cost_usd?: number;
      latency_ms?: number;
    },
  ): Promise<AgentTraceItem> {
    const url = buildUrl('/api/agent-traces', { view });
    return request<AgentTraceItem>(url, {
      method: 'POST',
      viewAttempt: view,
      body: JSON.stringify(payload),
    });
  },

  list(
    view: ViewMode,
    params?: { decision?: string; source?: string; limit?: number },
  ): Promise<{ items: AgentTraceItem[]; total: number; metrics: AgentTraceSummaryMetrics }> {
    const url = buildUrl('/api/agent-traces', { view, ...params });
    return request(url, { viewAttempt: view });
  },

  updateDecision(
    view: ViewMode,
    traceId: string,
    payload: { decision: 'pending' | 'accepted' | 'rejected' | 'rolled_back'; feedback_note?: string },
  ): Promise<AgentTraceItem> {
    const url = buildUrl(`/api/agent-traces/${encodeURIComponent(traceId)}/decision`, { view });
    return request<AgentTraceItem>(url, {
      method: 'PATCH',
      viewAttempt: view,
      body: JSON.stringify(payload),
    });
  },

  promoteToEval(
    view: ViewMode,
    traceId: string,
  ): Promise<{ already_promoted: boolean; eval_case_id: string; quality: string; name: string }> {
    const url = buildUrl(`/api/agent-traces/${encodeURIComponent(traceId)}/promote-eval`, { view });
    return request(url, { method: 'POST', viewAttempt: view });
  },

  remove(view: ViewMode, traceId: string): Promise<void> {
    const url = buildUrl(`/api/agent-traces/${encodeURIComponent(traceId)}`, { view });
    return request<void>(url, { method: 'DELETE', viewAttempt: view });
  },
};

export const opsApi = {
  overview(view: ViewMode): Promise<OpsOverviewData> {
    const url = buildUrl('/api/ops/overview', { view });
    return request<OpsOverviewData>(url, { viewAttempt: view });
  },

  insight(view: ViewMode): Promise<OpsInsightResponse> {
    const url = buildUrl('/api/ops/insight', { view });
    return request<OpsInsightResponse>(url, { method: 'POST', viewAttempt: view });
  },

  diagnose(
    view: ViewMode,
    payload: { alert_text: string; host_name?: string; deployment_id?: string; window_hours?: number },
  ): Promise<OpsDiagnoseResponse> {
    const url = buildUrl('/api/ops/diagnose', { view });
    return request<OpsDiagnoseResponse>(url, {
      method: 'POST',
      viewAttempt: view,
      body: JSON.stringify(payload),
    });
  },
};

// ---------------------------------------------------------------------------
// AI workspace (file tree / editor / inline assist)
// ---------------------------------------------------------------------------

export interface WorkspaceAssistPayload {
  action: WorkspaceActionType;
  code: string;
  language: string;
  filename?: string;
  instruction?: string;
  has_selection?: boolean;
  provider_id?: string | null;
}

export const workspaceApi = {
  list(view: ViewMode, q?: string): Promise<WorkspaceFileListResponse> {
    const url = buildUrl('/api/workspace/files', { view, q, limit: 200 });
    return request<WorkspaceFileListResponse>(url, { viewAttempt: view });
  },

  create(
    view: ViewMode,
    payload: { filename: string; language: string; content?: string; path?: string; require_new?: boolean },
  ): Promise<WorkspaceFile> {
    const url = buildUrl('/api/workspace/files', { view });
    return request<WorkspaceFile>(url, {
      method: 'POST',
      viewAttempt: view,
      body: JSON.stringify(payload),
    });
  },

  batchImport(
    view: ViewMode,
    payload: WorkspaceFileBatchPayload,
  ): Promise<WorkspaceFileBatchResponse> {
    const url = buildUrl('/api/workspace/files/batch', { view });
    return request<WorkspaceFileBatchResponse>(url, {
      method: 'POST',
      viewAttempt: view,
      body: JSON.stringify(payload),
    });
  },

  importTask(
    view: ViewMode,
    taskId: string,
    slot: WorkspaceImportSlot = 'both',
  ): Promise<WorkspaceTaskImportResponse> {
    const url = buildUrl(`/api/workspace/files/import-task/${encodeURIComponent(taskId)}`, { view });
    return request<WorkspaceTaskImportResponse>(url, {
      method: 'POST',
      viewAttempt: view,
      body: JSON.stringify({ slot }),
    });
  },

  get(view: ViewMode, id: string): Promise<WorkspaceFile> {
    const url = buildUrl(`/api/workspace/files/${encodeURIComponent(id)}`, { view });
    return request<WorkspaceFile>(url, { viewAttempt: view });
  },

  save(
    view: ViewMode,
    id: string,
    payload: { content: string; filename?: string; path?: string; expected_updated_at?: string },
  ): Promise<WorkspaceFile> {
    const url = buildUrl(`/api/workspace/files/${encodeURIComponent(id)}`, { view });
    return request<WorkspaceFile>(url, {
      method: 'PUT',
      viewAttempt: view,
      body: JSON.stringify(payload),
    });
  },

  remove(view: ViewMode, id: string): Promise<void> {
    const url = buildUrl(`/api/workspace/files/${encodeURIComponent(id)}`, { view });
    return request<void>(url, { method: 'DELETE', viewAttempt: view });
  },

  submitReview(view: ViewMode, id: string): Promise<WorkspaceFileReviewResponse> {
    const url = buildUrl(`/api/workspace/files/${encodeURIComponent(id)}/review`, { view });
    return request<WorkspaceFileReviewResponse>(url, {
      method: 'POST',
      viewAttempt: view,
      body: JSON.stringify({}),
    });
  },

  assist(view: ViewMode, payload: WorkspaceAssistPayload): Promise<WorkspaceAssistResult> {
    const url = buildUrl('/api/workspace/assist', { view });
    return request<WorkspaceAssistResult>(url, {
      method: 'POST',
      viewAttempt: view,
      body: JSON.stringify(payload),
    });
  },

  analyze(
    view: ViewMode,
    payload: { save_to_workspace?: boolean } = {},
  ): Promise<WorkspaceAnalyzeResult> {
    const url = buildUrl('/api/workspace/analyze', { view });
    return request<WorkspaceAnalyzeResult>(url, {
      method: 'POST',
      viewAttempt: view,
      body: JSON.stringify(payload),
    });
  },

  completeInline(
    payload: InlineCompletePayload,
    signal?: AbortSignal,
  ): Promise<InlineCompleteResult> {
    return request<InlineCompleteResult>('/api/workspace/complete', {
      method: 'POST',
      body: JSON.stringify(payload),
      signal,
    });
  },

  // v0.26.0 @codebase 全库检索
  reindexCodebase(
    view: ViewMode,
  ): Promise<CodebaseReindexResult> {
    const url = buildUrl('/api/workspace/codebase/reindex', { view });
    return request<CodebaseReindexResult>(url, {
      method: 'POST',
      viewAttempt: view,
      body: JSON.stringify({}),
    });
  },

  searchCodebase(
    view: ViewMode,
    query: string,
    limit?: number,
  ): Promise<CodebaseSearchResult> {
    const url = buildUrl('/api/workspace/codebase/search', { view });
    return request<CodebaseSearchResult>(url, {
      method: 'POST',
      viewAttempt: view,
      body: JSON.stringify({ query, limit }),
    });
  },

  // v0.26.0 项目规则 AGENTS.md
  getProjectRules(view: ViewMode): Promise<ProjectRulesResult> {
    const url = buildUrl('/api/workspace/project-rules', { view });
    return request<ProjectRulesResult>(url, { viewAttempt: view });
  },

  // v0.26.0 Composer 多文件编辑（Cursor 平替）
  compose(view: ViewMode, payload: ComposePayload): Promise<ComposeResult> {
    return request<ComposeResult>(buildUrl('/api/workspace/compose', { view }), {
      method: 'POST',
      viewAttempt: view,
      body: JSON.stringify(payload),
    });
  },

  // v0.26.0 Builder 落盘（Trae 平替）：需求级 TDD 产物一键写入目录树
  builderWrite(
    view: ViewMode,
    payload: { requirement_id: string; slot?: WorkspaceImportSlot },
  ): Promise<BuilderWriteResult> {
    return request<BuilderWriteResult>(buildUrl('/api/workspace/builder/write', { view }), {
      method: 'POST',
      viewAttempt: view,
      body: JSON.stringify(payload),
    });
  },
};

// ---------------------------------------------------------------------------
// AI daily / weekly activity reports (v0.26.0, WorkBuddy parity)
// ---------------------------------------------------------------------------

export const reportsApi = {
  list(view: ViewMode, period?: string, limit?: number): Promise<ReportListResponse> {
    const url = buildUrl('/api/reports', { view, period, limit });
    return request<ReportListResponse>(url, { viewAttempt: view });
  },

  get(view: ViewMode, reportId: string): Promise<ReportItem> {
    return request<ReportItem>(`/api/reports/${encodeURIComponent(reportId)}`, {
      viewAttempt: view,
    });
  },

  async generate(
    view: ViewMode,
    payload: ReportGeneratePayload = {},
  ): Promise<ReportItem> {
    const res = await request<ReportGenerateResponse>(buildUrl('/api/reports/generate', { view }), {
      method: 'POST',
      viewAttempt: view,
      body: JSON.stringify(payload),
    });
    return res.item;
  },
};

// ---------------------------------------------------------------------------
// Custom instruction library (v0.26.0, Trae parity)
// ---------------------------------------------------------------------------

export const instructionsApi = {
  list(view: ViewMode, limit?: number): Promise<InstructionListResponse> {
    const url = buildUrl('/api/instructions', { view, limit });
    return request<InstructionListResponse>(url, { viewAttempt: view });
  },

  create(view: ViewMode, payload: InstructionCreatePayload): Promise<InstructionItem> {
    return request<InstructionItem>(buildUrl('/api/instructions', { view }), {
      method: 'POST',
      viewAttempt: view,
      body: JSON.stringify(payload),
    });
  },

  update(view: ViewMode, id: string, payload: InstructionUpdatePayload): Promise<InstructionItem> {
    return request<InstructionItem>(buildUrl(`/api/instructions/${encodeURIComponent(id)}`, { view }), {
      method: 'PUT',
      viewAttempt: view,
      body: JSON.stringify(payload),
    });
  },

  use(view: ViewMode, id: string): Promise<{ usage_count: number }> {
    return request<{ usage_count: number }>(
      buildUrl(`/api/instructions/${encodeURIComponent(id)}/use`, { view }),
      { method: 'POST', viewAttempt: view, body: JSON.stringify({}) },
    );
  },

  remove(view: ViewMode, id: string): Promise<void> {
    return request<void>(buildUrl(`/api/instructions/${encodeURIComponent(id)}`, { view }), {
      method: 'DELETE',
      viewAttempt: view,
    });
  },
};

// ---------------------------------------------------------------------------
// Prompt self-evolution insights (v0.25.0)
// ---------------------------------------------------------------------------

export const insightsApi = {
  list(view: ViewMode, status?: string): Promise<PromptInsightListResponse> {
    const url = buildUrl('/api/insights', { view, status });
    return request<PromptInsightListResponse>(url, { viewAttempt: view });
  },

  generate(view: ViewMode, days: number): Promise<PromptInsight> {
    const url = buildUrl('/api/insights/generate', { view });
    return request<PromptInsight>(url, {
      method: 'POST',
      viewAttempt: view,
      body: JSON.stringify({ days }),
    });
  },

  adopt(view: ViewMode, insightId: string): Promise<PromptInsightAdoptResponse> {
    const url = buildUrl('/api/insights', { view });
    return request<PromptInsightAdoptResponse>(
      `${url}/${encodeURIComponent(insightId)}/adopt`,
      { method: 'POST', viewAttempt: view },
    );
  },

  dismiss(view: ViewMode, insightId: string): Promise<PromptInsight> {
    const url = buildUrl('/api/insights', { view });
    return request<PromptInsight>(`${url}/${encodeURIComponent(insightId)}/dismiss`, {
      method: 'POST',
      viewAttempt: view,
    });
  },

  remove(view: ViewMode, insightId: string): Promise<void> {
    const url = buildUrl('/api/insights', { view });
    return request<void>(`${url}/${encodeURIComponent(insightId)}`, {
      method: 'DELETE',
      viewAttempt: view,
    });
  },
};

export const terminalsApi = {
  listHosts(view: ViewMode): Promise<TerminalHostListResponse> {
    const url = buildUrl('/api/terminals/hosts', { view });
    return request<TerminalHostListResponse>(url, { viewAttempt: view });
  },

  createHost(view: ViewMode, payload: TerminalHostPayload): Promise<TerminalHost> {
    const url = buildUrl('/api/terminals/hosts', { view });
    return request<TerminalHost>(url, {
      method: 'POST',
      viewAttempt: view,
      body: JSON.stringify(payload),
    });
  },

  updateHost(
    view: ViewMode,
    hostId: string,
    payload: TerminalHostUpdatePayload,
  ): Promise<TerminalHost> {
    const url = buildUrl(`/api/terminals/hosts/${encodeURIComponent(hostId)}`, { view });
    return request<TerminalHost>(url, {
      method: 'PATCH',
      viewAttempt: view,
      body: JSON.stringify(payload),
    });
  },

  removeHost(view: ViewMode, hostId: string): Promise<void> {
    const url = buildUrl(`/api/terminals/hosts/${encodeURIComponent(hostId)}`, { view });
    return request<void>(url, { method: 'DELETE', viewAttempt: view });
  },

  testHost(view: ViewMode, hostId: string): Promise<TerminalHostTestResponse> {
    const url = buildUrl(`/api/terminals/hosts/${encodeURIComponent(hostId)}/test`, { view });
    return request<TerminalHostTestResponse>(url, {
      method: 'POST',
      viewAttempt: view,
      body: JSON.stringify({}),
    });
  },

  sftpList(
    view: ViewMode,
    hostId: string,
    path = '.',
  ): Promise<{
    cwd: string;
    parent: string | null;
    items: Array<{
      name: string;
      path: string;
      is_dir: boolean;
      size: number;
      mtime: number | null;
      permissions: string;
    }>;
  }> {
    const url = buildUrl(`/api/terminals/hosts/${encodeURIComponent(hostId)}/sftp/list`, { view, path });
    return request(url, { viewAttempt: view });
  },

  async sftpUpload(
    view: ViewMode,
    hostId: string,
    remoteDir: string,
    file: File,
  ): Promise<{ ok: boolean; path: string; size: number }> {
    const url = buildUrl(`/api/terminals/hosts/${encodeURIComponent(hostId)}/sftp/upload`, { view });
    const form = new FormData();
    form.append('path', remoteDir);
    form.append('file', file);
    const token = getStoredToken();
    const res = await fetch(url, {
      method: 'POST',
      headers: token ? { Authorization: `Bearer ${token}` } : undefined,
      body: form,
    });
    if (!res.ok) {
      let msg = `上传失败 (HTTP ${res.status})`;
      try {
        const j = (await res.json()) as { detail?: string };
        if (j.detail) msg = j.detail;
      } catch {
        // ignore
      }
      throw new ApiError(res.status, msg);
    }
    return (await res.json()) as { ok: boolean; path: string; size: number };
  },

  async sftpDownload(view: ViewMode, hostId: string, remotePath: string, filename: string): Promise<void> {
    const url = buildUrl(`/api/terminals/hosts/${encodeURIComponent(hostId)}/sftp/download`, {
      view,
      path: remotePath,
    });
    const token = getStoredToken();
    const res = await fetch(url, {
      headers: token ? { Authorization: `Bearer ${token}` } : undefined,
    });
    if (!res.ok) {
      let msg = `下载失败 (HTTP ${res.status})`;
      try {
        const j = (await res.json()) as { detail?: string };
        if (j.detail) msg = j.detail;
      } catch {
        // ignore
      }
      throw new ApiError(res.status, msg);
    }
    const blob = await res.blob();
    const objUrl = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = objUrl;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(objUrl), 2000);
  },

  sftpMkdir(view: ViewMode, hostId: string, path: string, name: string): Promise<{ ok: boolean; path: string }> {
    const url = buildUrl(`/api/terminals/hosts/${encodeURIComponent(hostId)}/sftp/mkdir`, { view });
    return request(url, {
      method: 'POST',
      viewAttempt: view,
      body: JSON.stringify({ path, name }),
    });
  },

  sftpDelete(view: ViewMode, hostId: string, path: string): Promise<{ ok: boolean; path: string }> {
    const url = buildUrl(`/api/terminals/hosts/${encodeURIComponent(hostId)}/sftp/entry`, { view, path });
    return request(url, { method: 'DELETE', viewAttempt: view });
  },

  sftpReadText(
    view: ViewMode,
    hostId: string,
    path: string,
  ): Promise<{ path: string; filename: string; content: string; size: number }> {
    const url = buildUrl(`/api/terminals/hosts/${encodeURIComponent(hostId)}/sftp/read`, { view, path });
    return request(url, { viewAttempt: view });
  },

  sftpWriteText(
    view: ViewMode,
    hostId: string,
    path: string,
    content: string,
  ): Promise<{ ok: boolean; path: string; size: number }> {
    const url = buildUrl(`/api/terminals/hosts/${encodeURIComponent(hostId)}/sftp/write`, { view });
    return request(url, {
      method: 'PUT',
      viewAttempt: view,
      body: JSON.stringify({ path, content }),
    });
  },

  hostMetrics(
    view: ViewMode,
    hostId: string,
  ): Promise<{
    ok: boolean;
    detail: string;
    cpu_pct: number | null;
    mem_used_mb: number | null;
    mem_total_mb: number | null;
    mem_pct: number | null;
    disk_pct: number | null;
    load_avg: string;
    uptime: string;
  }> {
    const url = buildUrl(`/api/terminals/hosts/${encodeURIComponent(hostId)}/metrics`, { view });
    return request(url, { viewAttempt: view });
  },

  runCommand(
    view: ViewMode,
    hostId: string,
    payload: { command: string; confirm?: boolean; acknowledge_danger?: boolean },
  ): Promise<TerminalCommandRunResult> {
    const url = buildUrl(`/api/terminals/hosts/${encodeURIComponent(hostId)}/commands`, { view });
    return request<TerminalCommandRunResult>(url, {
      method: 'POST',
      viewAttempt: view,
      body: JSON.stringify(payload),
    });
  },

  listAudit(
    view: ViewMode,
    hostId?: string,
    limit = 50,
  ): Promise<TerminalCommandAuditListResponse> {
    const url = buildUrl('/api/terminals/commands', { view, host_id: hostId, limit });
    return request<TerminalCommandAuditListResponse>(url, { viewAttempt: view });
  },

  createPlan(view: ViewMode, hostId: string, goal: string): Promise<TerminalPlan> {
    const url = buildUrl('/api/terminals/agent/plan', { view });
    return request<TerminalPlan>(url, {
      method: 'POST',
      viewAttempt: view,
      body: JSON.stringify({ host_id: hostId, goal }),
    });
  },

  getPlan(view: ViewMode, planId: string): Promise<TerminalPlan> {
    const url = buildUrl(`/api/terminals/plans/${encodeURIComponent(planId)}`, { view });
    return request<TerminalPlan>(url, { viewAttempt: view });
  },

  runPlan(view: ViewMode, planId: string, confirm = false): Promise<TerminalPlanRunResult> {
    const url = buildUrl(`/api/terminals/plans/${encodeURIComponent(planId)}/run`, { view });
    return request<TerminalPlanRunResult>(url, {
      method: 'POST',
      viewAttempt: view,
      body: JSON.stringify({ confirm }),
    });
  },

  explain(view: ViewMode, command: string): Promise<TerminalExplainResult> {
    const url = buildUrl('/api/terminals/agent/explain', { view });
    return request<TerminalExplainResult>(url, {
      method: 'POST',
      viewAttempt: view,
      body: JSON.stringify({ command }),
    });
  },

  suggest(view: ViewMode, hostId: string, prefix: string): Promise<TerminalSuggestResult> {
    const url = buildUrl('/api/terminals/agent/suggest', { view });
    return request<TerminalSuggestResult>(url, {
      method: 'POST',
      viewAttempt: view,
      body: JSON.stringify({ host_id: hostId, prefix }),
    });
  },

  listSnippets(view: ViewMode): Promise<TerminalSnippetListResponse> {
    const url = buildUrl('/api/terminals/snippets', { view });
    return request<TerminalSnippetListResponse>(url, { viewAttempt: view });
  },

  createSnippet(view: ViewMode, payload: TerminalSnippetPayload): Promise<TerminalSnippet> {
    const url = buildUrl('/api/terminals/snippets', { view });
    return request<TerminalSnippet>(url, {
      method: 'POST',
      viewAttempt: view,
      body: JSON.stringify(payload),
    });
  },

  updateSnippet(
    view: ViewMode,
    snippetId: string,
    payload: Partial<TerminalSnippetPayload>,
  ): Promise<TerminalSnippet> {
    const url = buildUrl(`/api/terminals/snippets/${encodeURIComponent(snippetId)}`, { view });
    return request<TerminalSnippet>(url, {
      method: 'PATCH',
      viewAttempt: view,
      body: JSON.stringify(payload),
    });
  },

  removeSnippet(view: ViewMode, snippetId: string): Promise<void> {
    const url = buildUrl(`/api/terminals/snippets/${encodeURIComponent(snippetId)}`, { view });
    return request<void>(url, { method: 'DELETE', viewAttempt: view });
  },
};

export const skillsApi = {
  list(view: ViewMode, category?: SkillCategory, q?: string): Promise<SkillListResponse> {
    const url = buildUrl('/api/skills', { view, category, q });
    return request<SkillListResponse>(url, { viewAttempt: view });
  },

  create(view: ViewMode, payload: SkillCreatePayload): Promise<Skill> {
    const url = buildUrl('/api/skills', { view });
    return request<Skill>(url, {
      method: 'POST',
      viewAttempt: view,
      body: JSON.stringify(payload),
    });
  },

  update(view: ViewMode, skillId: string, payload: SkillPayload): Promise<Skill> {
    const url = buildUrl(`/api/skills/${encodeURIComponent(skillId)}`, { view });
    return request<Skill>(url, {
      method: 'PATCH',
      viewAttempt: view,
      body: JSON.stringify(payload),
    });
  },

  remove(view: ViewMode, skillId: string): Promise<void> {
    const url = buildUrl(`/api/skills/${encodeURIComponent(skillId)}`, { view });
    return request<void>(url, { method: 'DELETE', viewAttempt: view });
  },

  feedback(view: ViewMode, skillId: string, useful: boolean): Promise<Skill> {
    const url = buildUrl(`/api/skills/${encodeURIComponent(skillId)}/feedback`, { view });
    return request<Skill>(url, {
      method: 'POST',
      viewAttempt: view,
      body: JSON.stringify({ useful }),
    });
  },

  evolve(view: ViewMode): Promise<SkillEvolutionSummary> {
    const url = buildUrl('/api/skills/evolve', { view });
    return request<SkillEvolutionSummary>(url, { method: 'POST', viewAttempt: view });
  },

  listEvolutionLogs(view: ViewMode): Promise<SkillEvolutionLogListResponse> {
    const url = buildUrl('/api/skills/evolution-logs', { view });
    return request<SkillEvolutionLogListResponse>(url, { viewAttempt: view });
  },

  exportBundle(view: ViewMode): Promise<SkillExportBundle> {
    const url = buildUrl('/api/skills/export', { view });
    return request<SkillExportBundle>(url, { viewAttempt: view });
  },

  importBundle(view: ViewMode, skills: SkillExportItem[]): Promise<SkillImportResponse> {
    const url = buildUrl('/api/skills/import', { view });
    return request<SkillImportResponse>(url, {
      method: 'POST',
      viewAttempt: view,
      body: JSON.stringify({ skills }),
    });
  },
};

export const marketApi = {
  list(
    view: ViewMode,
    params?: { q?: string; category?: string; sort?: MarketSort }
  ): Promise<MarketListResponse> {
    const url = buildUrl('/api/market/plugins', { view, ...params });
    return request<MarketListResponse>(url, { viewAttempt: view });
  },

  detail(view: ViewMode, slug: string): Promise<MarketPluginDetail> {
    const url = buildUrl(`/api/market/plugins/${encodeURIComponent(slug)}`, { view });
    return request<MarketPluginDetail>(url, { viewAttempt: view });
  },

  install(view: ViewMode, slug: string): Promise<MarketInstallResponse> {
    const url = buildUrl(`/api/market/plugins/${encodeURIComponent(slug)}/install`, { view });
    return request<MarketInstallResponse>(url, { method: 'POST', viewAttempt: view });
  },

  listInstalls(view: ViewMode): Promise<MarketInstallListResponse> {
    const url = buildUrl('/api/market/installs', { view });
    return request<MarketInstallListResponse>(url, { viewAttempt: view });
  },

  toggleInstall(view: ViewMode, installId: string, isEnabled: boolean): Promise<void> {
    const url = buildUrl(`/api/market/installs/${encodeURIComponent(installId)}`, { view });
    return request<void>(url, {
      method: 'PATCH',
      viewAttempt: view,
      body: JSON.stringify({ is_enabled: isEnabled }),
    });
  },

  uninstall(view: ViewMode, installId: string): Promise<MarketUninstallResponse> {
    const url = buildUrl(`/api/market/installs/${encodeURIComponent(installId)}`, { view });
    return request<MarketUninstallResponse>(url, { method: 'DELETE', viewAttempt: view });
  },

  search(view: ViewMode, query: string): Promise<MarketSearchResponse> {
    const url = buildUrl('/api/market/search', { view });
    return request<MarketSearchResponse>(url, {
      method: 'POST',
      viewAttempt: view,
      body: JSON.stringify({ query }),
    });
  },
};

// ---------------------------------------------------------------------------
// Agent platform (personas + tool sets, selectable in chat)
// ---------------------------------------------------------------------------

export const agentsApi = {
  list(view: ViewMode, includeDisabled = false): Promise<AgentListResponse> {
    const url = buildUrl('/api/agents', { view, include_disabled: includeDisabled });
    return request<AgentListResponse>(url, { viewAttempt: view });
  },

  create(view: ViewMode, payload: AgentCreateRequest): Promise<AgentProfileItem> {
    const url = buildUrl('/api/agents', { view });
    return request<AgentProfileItem>(url, {
      method: 'POST',
      viewAttempt: view,
      body: JSON.stringify(payload),
    });
  },

  generateDraft(
    view: ViewMode,
    payload: { goal: string; provider_id?: string | null },
  ): Promise<{
    name: string;
    slug: string;
    icon: string;
    description: string;
    when_to_call: string;
    system_prompt: string;
    model: string;
    is_fallback: boolean;
  }> {
    const url = buildUrl('/api/agents/generate-draft', { view });
    return request(url, {
      method: 'POST',
      viewAttempt: view,
      body: JSON.stringify({
        goal: payload.goal,
        provider_id: payload.provider_id ?? null,
      }),
    });
  },

  toggle(view: ViewMode, id: string, isEnabled: boolean): Promise<AgentProfileItem> {
    const url = buildUrl(`/api/agents/${encodeURIComponent(id)}`, { view });
    return request<AgentProfileItem>(url, {
      method: 'PATCH',
      viewAttempt: view,
      body: JSON.stringify({ is_enabled: isEnabled }),
    });
  },

  remove(view: ViewMode, id: string): Promise<{ deleted: boolean; id: string }> {
    const url = buildUrl(`/api/agents/${encodeURIComponent(id)}`, { view });
    return request<{ deleted: boolean; id: string }>(url, {
      method: 'DELETE',
      viewAttempt: view,
    });
  },
};

export const notificationsApi = {
  list(view: ViewMode): Promise<NotificationListResponse> {
    const url = buildUrl('/api/notifications', { view });
    return request<NotificationListResponse>(url, { viewAttempt: view });
  },

  markRead(view: ViewMode, id: string): Promise<{ id: string; is_read: boolean }> {
    const url = buildUrl(`/api/notifications/${id}/read`, { view });
    return request<{ id: string; is_read: boolean }>(url, {
      method: 'PATCH',
      viewAttempt: view,
    });
  },

  markAllRead(view: ViewMode): Promise<NotificationReadAllResponse> {
    const url = buildUrl('/api/notifications/read-all', { view });
    return request<NotificationReadAllResponse>(url, {
      method: 'POST',
      viewAttempt: view,
    });
  },

  remove(view: ViewMode, id: string): Promise<NotificationDeleteResponse> {
    const url = buildUrl(`/api/notifications/${encodeURIComponent(id)}`, { view });
    return request<NotificationDeleteResponse>(url, {
      method: 'DELETE',
      viewAttempt: view,
    });
  },

  clearRead(view: ViewMode): Promise<NotificationClearReadResponse> {
    const url = buildUrl('/api/notifications/clear-read', { view });
    return request<NotificationClearReadResponse>(url, {
      method: 'POST',
      viewAttempt: view,
    });
  },
};

export const llmProvidersApi = {
  discoverOllama(
    view: ViewMode,
    baseUrl = 'http://127.0.0.1:11434',
  ): Promise<{
    reachable: boolean;
    base_url: string;
    openai_base_url: string;
    models: Array<{ name: string; size_gb: number; family: string; parameter_size: string }>;
    detail: string;
  }> {
    const url = buildUrl('/api/llm-providers/ollama/discover', { view, base_url: baseUrl });
    return request(url, { viewAttempt: view });
  },

  list(view: ViewMode): Promise<LLMProviderListResponse> {
    const url = buildUrl('/api/llm-providers', { view });
    return request<LLMProviderListResponse>(url, { viewAttempt: view });
  },

  active(view: ViewMode): Promise<LLMProviderActiveResponse> {
    const url = buildUrl('/api/llm-providers/active', { view });
    return request<LLMProviderActiveResponse>(url, { viewAttempt: view });
  },

  create(view: ViewMode, payload: LLMProviderCreatePayload): Promise<LLMProvider> {
    const url = buildUrl('/api/llm-providers', { view });
    return request<LLMProvider>(url, {
      method: 'POST',
      viewAttempt: view,
      body: JSON.stringify(payload),
    });
  },

  update(view: ViewMode, providerId: string, payload: LLMProviderPayload): Promise<LLMProvider> {
    const url = buildUrl(`/api/llm-providers/${encodeURIComponent(providerId)}`, { view });
    return request<LLMProvider>(url, {
      method: 'PATCH',
      viewAttempt: view,
      body: JSON.stringify(payload),
    });
  },

  remove(view: ViewMode, providerId: string): Promise<void> {
    const url = buildUrl(`/api/llm-providers/${encodeURIComponent(providerId)}`, { view });
    return request<void>(url, { method: 'DELETE', viewAttempt: view });
  },

  activate(view: ViewMode, providerId: string): Promise<LLMProvider> {
    const url = buildUrl(`/api/llm-providers/${encodeURIComponent(providerId)}/activate`, { view });
    return request<LLMProvider>(url, { method: 'POST', viewAttempt: view });
  },

  test(view: ViewMode, providerId: string): Promise<LLMProviderTestResponse> {
    const url = buildUrl(`/api/llm-providers/${encodeURIComponent(providerId)}/test`, { view });
    return request<LLMProviderTestResponse>(url, { method: 'POST', viewAttempt: view });
  },
};

export function buildTerminalWsUrl(hostId: string, cols: number, rows: number): string | null {
  const token = getStoredToken();
  if (!token) {
    return null;
  }
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  const base = `${proto}//${window.location.host}/api/terminals/ws`;
  const params = new URLSearchParams({
    token,
    host_id: hostId,
    cols: String(Math.max(cols, 2)),
    rows: String(Math.max(rows, 2)),
  });
  return `${base}?${params.toString()}`;
}

export interface StreamReviewCallbacks {
  onStage?: (payload: SseStagePayload) => void;
  onCompleted?: (payload: SseCompletedPayload) => void;
  onFailed?: (payload: SseFailedPayload) => void;
  onEvent?: (event: SseReviewEvent) => void;
  onError?: (err: Error) => void;
  onClose?: () => void;
}

function parseSseFrame(rawFrame: string): { eventName: string; dataStr: string } | null {
  const lines = rawFrame.split('\n');
  let eventName = 'message';
  const dataLines: string[] = [];

  for (const line of lines) {
    if (!line || line.startsWith(':')) {
      continue;
    }
    if (line.startsWith('event:')) {
      eventName = line.slice(6).trim();
    } else if (line.startsWith('data:')) {
      const value = line.slice(5);
      dataLines.push(value.startsWith(' ') ? value.slice(1) : value);
    }
  }

  if (dataLines.length === 0) {
    return null;
  }
  return {
    eventName,
    dataStr: dataLines.join('\n'),
  };
}

function dispatchSseFrame(
  eventName: string,
  dataStr: string,
  callbacks: StreamReviewCallbacks,
): void {
  try {
    const parsed = JSON.parse(dataStr) as Record<string, unknown>;
    const resolvedType =
      eventName === 'completed' || parsed.status === 'completed' || parsed.step === 'completed'
        ? 'completed'
        : eventName === 'failed' || parsed.status === 'failed' || parsed.step === 'failed'
          ? 'failed'
          : 'stage';

    if (resolvedType === 'completed') {
      const payload = parsed as unknown as SseCompletedPayload;
      callbacks.onCompleted?.(payload);
      callbacks.onEvent?.({ event: 'completed', data: payload });
    } else if (resolvedType === 'failed') {
      const payload = parsed as unknown as SseFailedPayload;
      callbacks.onFailed?.(payload);
      callbacks.onEvent?.({ event: 'failed', data: payload });
    } else {
      const payload = parsed as unknown as SseStagePayload;
      callbacks.onStage?.(payload);
      callbacks.onEvent?.({ event: 'stage', data: payload });
    }
  } catch {
    // Ignore malformed JSON frames cleanly
  }
}

export async function streamReviewEvents(
  reviewId: string,
  view: ViewMode,
  callbacks: StreamReviewCallbacks,
  signal?: AbortSignal,
): Promise<void> {
  const token = getStoredToken();
  if (!token) {
    clearStoredToken();
    unauthorizedHandler?.();
    throw new ApiError(401, '未登录或会话已失效');
  }

  const url = buildUrl(`/api/reviews/${encodeURIComponent(reviewId)}/stream`, { view });

  const response = await fetch(url, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'text/event-stream',
    },
    cache: 'no-store',
    signal,
  });

  if (!response.ok) {
    const { message, detail } = await extractErrorMessage(response);
    if (response.status === 401) {
      clearStoredToken();
      unauthorizedHandler?.();
    } else if (response.status === 403 && view === 'admin') {
      forbiddenViewHandler?.(message || '权限不足：仅管理员可访问管理视角');
    }
    const err = new ApiError(response.status, message, detail);
    callbacks.onError?.(err);
    throw err;
  }

  if (!response.body) {
    const err = new Error('浏览器不支持流式响应读取');
    callbacks.onError?.(err);
    throw err;
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) {
        break;
      }

      buffer += decoder.decode(value, { stream: true });
      const hasTrailingCr = buffer.endsWith('\r');
      const safeHead = hasTrailingCr ? buffer.slice(0, -1) : buffer;
      const normalizedHead = safeHead.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
      buffer = hasTrailingCr ? `${normalizedHead}\r` : normalizedHead;

      let boundary = buffer.indexOf('\n\n');
      while (boundary !== -1) {
        const rawFrame = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary + 2);
        const parsedFrame = parseSseFrame(rawFrame);
        if (parsedFrame) {
          dispatchSseFrame(parsedFrame.eventName, parsedFrame.dataStr, callbacks);
        }
        boundary = buffer.indexOf('\n\n');
      }
    }

    buffer += decoder.decode();
    buffer = buffer.replace(/\r\n/g, '\n').replace(/\r/g, '\n');

    let boundary = buffer.indexOf('\n\n');
    while (boundary !== -1) {
      const rawFrame = buffer.slice(0, boundary);
      buffer = buffer.slice(boundary + 2);
      const parsedFrame = parseSseFrame(rawFrame);
      if (parsedFrame) {
        dispatchSseFrame(parsedFrame.eventName, parsedFrame.dataStr, callbacks);
      }
      boundary = buffer.indexOf('\n\n');
    }

    const trailing = buffer.trim();
    if (trailing) {
      const parsedFrame = parseSseFrame(trailing);
      if (parsedFrame) {
        dispatchSseFrame(parsedFrame.eventName, parsedFrame.dataStr, callbacks);
      }
    }
    callbacks.onClose?.();
  } catch (err) {
    if (signal?.aborted) {
      return;
    }
    const normalized = err instanceof Error ? err : new Error(String(err));
    callbacks.onError?.(normalized);
    throw normalized;
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // Reader already released
    }
  }
}
