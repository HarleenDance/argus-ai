export type UserRole = 'admin' | 'user';
export type ViewMode = 'user' | 'admin';
export type ThemeMode = 'light' | 'dark';

export interface IntegrationStatus {
  llm_configured?: boolean;
  llm_model?: string;
  llm_base_url?: string;
  github_configured?: boolean;
  github_token_configured?: boolean;
  github_webhook_configured?: boolean;
  [key: string]: unknown;
}

export interface User {
  id: string;
  username: string;
  email: string;
  display_name: string;
  role: UserRole;
  is_active?: boolean;
  monthly_token_quota?: number | null;
  last_login_at?: string | null;
  created_at: string;
  updated_at?: string;
  integrations?: IntegrationStatus;
  using_default_password?: boolean;
}

export interface SftpEntryItem {
  name: string;
  path: string;
  is_dir: boolean;
  size: number;
  mtime: number | null;
  permissions: string;
}

export interface SftpListResponse {
  cwd: string;
  parent: string | null;
  items: SftpEntryItem[];
}

export interface AuthResponse {
  access_token: string;
  token_type: 'bearer' | string;
  user: User;
}

export interface RegisterPayload {
  username: string;
  email: string;
  password: string;
  display_name?: string;
}

export interface LoginPayload {
  username_or_email?: string;
  username?: string;
  email?: string;
  password: string;
}

export interface UpdateMePayload {
  display_name?: string;
  email?: string;
}

export interface ChangePasswordPayload {
  old_password: string;
  new_password: string;
}

export interface LoginAuditItem {
  id: string;
  user_id: string | null;
  username: string;
  ip: string;
  user_agent: string;
  ok: boolean;
  reason: string;
  created_at: string;
}

export interface LoginAuditListResponse {
  items: LoginAuditItem[];
  total: number;
}

export interface AdminUserUpdatePayload {
  is_active?: boolean;
  role?: UserRole;
  monthly_token_quota?: number | null;
}

export type ReviewSource = 'manual' | 'github_webhook' | 'pipeline';
export type ReviewStatus =
  | 'pending'
  | 'parsing'
  | 'llm_review'
  | 'persisting'
  | 'completed'
  | 'failed';
export type ReviewVerdict = 'approve' | 'comment' | 'request_changes';

export type IssueSeverity = 'critical' | 'high' | 'medium' | 'low' | 'info';
export type IssueCategory = 'security' | 'bug' | 'performance' | 'maintainability' | 'style';
export type IssueStatus = 'open' | 'resolved';

export interface ReviewIssue {
  id: string;
  review_id: string;
  owner_id?: string | null;
  title: string;
  severity: IssueSeverity;
  category: IssueCategory;
  status: IssueStatus;
  file_path: string;
  line_number?: number | null;
  evidence_snippet: string;
  description: string;
  suggestion: string;
  needs_manual_confirmation: boolean;
  cached_fix_prompt?: string | null;
  cached_fix_steps?: string[] | null;
  resolved_at?: string | null;
  created_at: string;
}

export interface ReviewSummary {
  id: string;
  owner_id?: string | null;
  owner_username?: string | null;
  title: string;
  source: ReviewSource;
  requirement_id?: string | null;
  repo_name?: string | null;
  branch?: string | null;
  commit_sha?: string | null;
  pr_number?: number | null;
  idempotency_key?: string | null;
  diff_truncated: boolean;
  original_diff_chars: number;
  processed_diff_chars: number;
  ignored_files: string[];
  preprocessing_notes: string[];
  status: ReviewStatus;
  verdict?: ReviewVerdict | null;
  score?: number | null;
  summary?: string | null;
  error_message?: string | null;
  total_tokens: number;
  estimated_cost_usd: number | string;
  duration_ms: number;
  model_used?: string | null;
  is_fallback: boolean;
  github_comment_posted: boolean;
  manual_review_status?: ManualReviewStatus | null;
  manual_review_comment?: string | null;
  manual_reviewed_at?: string | null;
  issues_count?: number;
  open_issues_count?: number;
  deduplicated?: boolean;
  created_at: string;
  completed_at?: string | null;
}

export type ManualReviewStatus = 'approved' | 'rejected';

export interface ManualReviewRequest {
  verdict: ManualReviewStatus;
  comment?: string | null;
}

export interface VerificationOptions {
  provider_id: string;
  debate: boolean;
  sample_percent?: number;
  max_calls?: number;
  max_issues?: number;
  timeout_seconds?: number;
  max_tokens?: number;
  workspace_folder?: string;
}

export interface CodeCitation {
  path: string;
  line: number;
  text: string;
  kind: string;
}

export interface ConsensusAudit {
  agreed: number; total: number; agreement: number | null;
  models: string[]; verdicts: string[]; flags: string[]; diff_sha256: string;
  draw: number | null; sampled: boolean; route: 'disputed' | 'sampled' | 'recorded';
  sample_percent: number; base_percent: number; confidence_floor: number;
  feedback_active: boolean; needs_manual?: boolean; probe?: string;
  checked?: CodeCitation[]; observation?: string;
}

export interface VerificationTrace {
  audit?: ConsensusAudit;
  status: string;
  tokens: number;
  estimated_usd: number;
  context?: { status: string; files?: number; snapshot?: string; mismatched_files?: string[]; syntax_errors?: string[] };
  steps: { stage: string; status: string; model: string; duration_ms: number; tokens?: number; estimated_usd?:number }[];
  items: {
    title: string; path: string; line?: number; decision: string; origin: string; agreement: boolean;
    questions?: string[]; terms?: string[]; anchor?: CodeCitation; evidence?: CodeCitation[];
    explanation?: string; response?: string; reason?: string; related?: number[]; merged_into?: number;
    association?: string; connecting?: CodeCitation[];
    sources?: {model: string; evidence?: CodeCitation | null; confidence?: number | null}[];
    attempts?: {questions?: string[]; terms?: string[]; reason?: string; evidence?: CodeCitation[]}[];
    flags?: string[]; retry_stop?: string;
  }[];
}

export interface ReviewDetail extends ReviewSummary {
  engineering?: {
    primary?:{model:string;status:string;tokens:number;ms:number;usd:number;verdict:string;issues:number;fallback:boolean};
    baseline?:{id:string;model:string;cost:number;ms:number;tokens:number;verdict:string;verified:boolean;fallback:boolean;issues:{path:string;line?:number;title:string}[]};
    route?:{model:string;role:string;reasons:string[];input_estimate?:number;economy_usd?:number|null;complex_usd?:number|null};pr_policy?:boolean;comment?:string;use_memory?:boolean;matches?:{id:string;path:string;reason:string}[]} | null;
  verification_trace?: VerificationTrace | null;
  missed_issue_at?: string | null;
  raw_diff?: string;
  processed_diff?: string | null;
  issues: ReviewIssue[];
}

export interface CreateReviewPayload {
  replay_of?: string;
  primary_provider_id?: string;
  routing?: {economy:string;complex:string};
  use_memory?: boolean;
  verification?: VerificationOptions;
  title?: string;
  raw_diff: string;
  repo_name?: string;
  branch?: string;
  commit_sha?: string;
  idempotency_key?: string;
}

export interface ReviewListResponse {
  items: ReviewSummary[];
  total: number;
  active_count: number;
}

export interface ActiveStatusResponse {
  running: boolean;
  active_count: number;
  active_review_ids: string[];
}

export type ReviewStepKey = 'parsing' | 'llm_review' | 'persisting' | 'completed' | 'failed';
export type StepExecutionStatus = 'pending' | 'running' | 'completed' | 'failed';

export interface SseStagePayload {
  review_id: string;
  status: ReviewStatus;
  step: ReviewStepKey;
  step_status: StepExecutionStatus | string;
  progress: number;
  message: string;
  meta?: Record<string, unknown>;
  timestamp: string;
}

export interface SseCompletedMeta {
  verdict?: ReviewVerdict | null;
  score?: number | null;
  issues_count?: number;
  total_tokens?: number;
  estimated_cost_usd?: number | string;
  duration_ms?: number;
  diff_truncated?: boolean;
  ignored_files?: string[];
  preprocessing_notes?: string[];
  [key: string]: unknown;
}

export interface SseCompletedPayload {
  review_id: string;
  status: 'completed';
  step: 'completed';
  step_status: 'completed';
  progress: 100;
  message: string;
  meta: SseCompletedMeta;
  timestamp: string;
}

export interface SseFailedPayload {
  review_id: string;
  status: 'failed';
  step: 'failed';
  step_status: 'failed';
  progress?: number;
  message: string;
  error: string;
  timestamp: string;
}

export type SseReviewEvent =
  | { event: 'stage'; data: SseStagePayload }
  | { event: 'completed'; data: SseCompletedPayload }
  | { event: 'failed'; data: SseFailedPayload };

export interface IssueListResponse {
  items: ReviewIssue[];
  total: number;
  open_count: number;
  resolved_count: number;
}

export interface UpdateIssueStatusResponse {
  issue: ReviewIssue;
  scope_open_count: number;
  review_open_count: number;
}

export interface IssueBulkUpdateResponse {
  updated: number;
  missing: number;
  scope_open_count: number;
  scope_resolved_count: number;
}

export type AutoFixStatus = 'pending' | 'running' | 'completed' | 'failed';
export type AutoFixConfidence = 'high' | 'medium' | 'low';
export type AutoFixContextMode = 'full_file' | 'snippet';
export type AutoFixReviewStatus = 'unreviewed' | 'approved' | 'rejected';

export interface IssueAutoFix {
  validation?: {state: string; regression?: string; existing?: string; prior?: unknown;
    results?: {stage:string; status:string; ms:number; output:string}[]} | null;
  id: string;
  issue_id: string;
  status: AutoFixStatus;
  context_mode: AutoFixContextMode;
  patch_code: string | null;
  explanation: string | null;
  confidence: AutoFixConfidence | null;
  model_used: string;
  is_fallback: boolean;
  error_message: string | null;
  review_status: AutoFixReviewStatus;
  review_comment: string | null;
  reviewed_at: string | null;
  applied_at: string | null;
  applied_file_id: string | null;
  created_at: string;
  completed_at: string | null;
}

export interface IssueAutoFixReviewRequest {
  verdict: 'approved' | 'rejected';
  comment?: string | null;
}

export interface IssueAutoFixResponse {
  fix: IssueAutoFix;
}

export interface IssueAutoFixApplyResponse {
  fix: IssueAutoFix;
  file_id: string;
  filename: string;
  created: boolean;
  issue: ReviewIssue;
}

export interface ReviewDeleteResponse {
  id: string;
  deleted: boolean;
}

export interface FixPromptResponse {
  issue_id: string;
  prompt_markdown: string;
  verification_steps: string[];
  model: string;
  is_fallback: boolean;
  generated_at: string;
}

export interface RecentScoreItem {
  review_id?: string;
  id?: string;
  title: string;
  score: number;
  verdict?: ReviewVerdict | null;
  created_at: string;
}

export interface RecentActivityItem {
  id?: string;
  review_id?: string;
  type?: string;
  title: string;
  subtitle?: string;
  repo_name?: string | null;
  branch?: string | null;
  source?: ReviewSource | string;
  status?: string;
  verdict?: ReviewVerdict | null;
  score?: number | null;
  issues_count?: number;
  created_at: string;
}

export interface DashboardData {
  open_issues_count: number;
  resolved_issues_count: number;
  total_issues_count: number;
  recent_scores: RecentScoreItem[];
  recent_activities: RecentActivityItem[];
  active_reviews_count: number;
}

export type DistributionMap = Record<string, number>;

export interface StatsData {
  total_reviews: number;
  completed_reviews: number;
  failed_reviews: number;
  average_score: number | null;
  total_issues: number;
  open_issues: number;
  resolved_issues: number;
  severity_distribution: DistributionMap;
  category_distribution: DistributionMap;
  total_tokens: number;
  total_cost_usd: number | string;
  average_duration_ms: number;
}

export interface UsageModelEntry {
  model: string;
  calls: number;
  total_tokens: number;
  total_cost_usd: number | string;
  fallback_calls: number;
}

export interface UsageDayEntry {
  date: string;
  calls: number;
  total_tokens: number;
  total_cost_usd: number | string;
}

export interface UsageOperationEntry {
  operation: string;
  calls: number;
  total_tokens: number;
}

export interface UsageDashboardData {
  quota: number | null;
  quota_used: number;
  quota_remaining: number | null;
  month_tokens: number;
  month_cost_usd: number | string;
  month_calls: number;
  window_days: number;
  window_tokens: number;
  window_cost_usd: number | string;
  window_calls: number;
  by_model: UsageModelEntry[];
  by_day: UsageDayEntry[];
  by_operation: UsageOperationEntry[];
}

export interface PromptInsightOperationEntry {
  operation: string;
  total_failures: number;
  fallback_count: number;
  error_count: number;
  quota_exceeded_count: number;
  models: string[];
  sample_errors: string[];
}

export interface PromptInsight {
  id: string;
  status: string;
  suggestion_text: string;
  model_used: string;
  is_fallback: boolean;
  failure_digest: { window_days: number; operations: PromptInsightOperationEntry[] } | null;
  adopted_knowledge_id: string | null;
  created_at: string;
}

export interface PromptInsightListResponse {
  items: PromptInsight[];
  total: number;
}

export interface PromptInsightAdoptResponse {
  insight: PromptInsight;
  knowledge_id: string;
  knowledge_title: string;
}

export interface BackupEntry {
  filename: string;
  size_bytes: number;
  created_at: string;
}

export interface BackupListResponse {
  items: BackupEntry[];
  dir: string;
  keep_count: number;
  interval_hours: number;
  enabled: boolean;
}

export interface BackupRunResponse {
  filename: string;
  size_bytes: number;
  path: string;
}

export interface SimulatedRelease {
  version: string;
  isMajor: boolean;
  title: string;
  summary: string;
  date: string;
  items: {
    type: 'feat' | 'fix' | 'perf' | 'security';
    text: string;
    pr: string;
  }[];
}

// ---------------------------------------------------------------------------
// Chat assistant
// ---------------------------------------------------------------------------

export type ChatContextType = 'general' | 'review' | 'issue';

export interface ChatToolCall {
  tool: string;
  args: Record<string, unknown>;
}

export interface ChatMessage {
  id: string;
  session_id: string;
  role: 'user' | 'assistant' | 'tool';
  content: string;
  model_used?: string | null;
  is_fallback?: boolean;
  total_tokens?: number;
  estimated_cost_usd?: number | string | null;
  latency_ms?: number;
  created_at: string;
  tool_call?: ChatToolCall | null;
  tool_status?: string;
  agent_key?: string;
  attachments?: ChatMessageAttachment[] | null;
}

export interface ChatMessageAttachment {
  filename: string;
  mime_type: string;
  size: number;
}

export interface ChatSendAttachment {
  filename: string;
  mime_type: string;
  size: number;
  text?: string | null;
  data_base64?: string | null;
}

export interface ChatSession {
  id: string;
  title: string;
  context_type: ChatContextType;
  context_review_id?: string | null;
  context_issue_id?: string | null;
  created_at: string;
  updated_at: string;
}

export interface ChatSessionSummary extends ChatSession {
  message_count: number;
  last_message_preview?: string | null;
  last_message_at?: string | null;
}

export interface ChatSessionDetail extends ChatSession {
  messages: ChatMessage[];
}

export interface ChatSessionListResponse {
  items: ChatSessionSummary[];
  total: number;
}

export interface ChatSendResponse {
  session_id: string;
  user_message: ChatMessage;
  assistant_message: ChatMessage;
  session_title: string;
  tool_call?: ChatToolCall | null;
  agent_finished?: boolean;
}

export interface ChatToolResultResponse {
  assistant_message: ChatMessage;
  tool_call?: ChatToolCall | null;
  agent_finished?: boolean;
}

export interface ChatCommitMessageResponse {
  message: string;
}

// ---------------------------------------------------------------------------
// SDD requirements & TDD tasks
// ---------------------------------------------------------------------------

export type RequirementPriority = 'high' | 'medium' | 'low';
export type RequirementStatus =
  | 'draft'
  | 'decomposing'
  | 'decomposed'
  | 'in_progress'
  | 'completed'
  | 'archived';
export type PipelineStage =
  | 'requirement'
  | 'sdd'
  | 'tdd'
  | 'review'
  | 'gate'
  | 'testing'
  | 'release';
export type TaskStatus =
  | 'pending'
  | 'generating_tests'
  | 'tests_generated'
  | 'generating_code'
  | 'code_generated'
  | 'test_failed'
  | 'completed'
  | 'failed';
export type TestRunStatus = 'passed' | 'failed' | 'not_run';

export interface Requirement {
  id: string;
  owner_id?: string | null;
  title: string;
  description: string;
  priority: RequirementPriority;
  language: string;
  status: RequirementStatus;
  pipeline_stage: PipelineStage;
  created_at: string;
  updated_at: string;
  decomposed_at?: string | null;
}

export interface RequirementSummary extends Requirement {
  task_count: number;
  completed_task_count: number;
  failed_task_count: number;
}

export interface RequirementTask {
  id: string;
  requirement_id: string;
  owner_id?: string | null;
  order_index: number;
  title: string;
  description: string;
  acceptance_criteria: string[];
  priority: RequirementPriority;
  language: string;
  status: TaskStatus;
  test_code?: string | null;
  implementation_code?: string | null;
  last_test_status: TestRunStatus;
  last_test_mode?: string | null;
  last_test_output?: string | null;
  last_coverage_percent?: number | null;
  assignee_id?: string | null;
  assignee_username?: string | null;
  due_date?: string | null;
  created_at: string;
  updated_at: string;
}

export interface TaskUpdatePayload {
  status?: TaskStatus;
  assignee_id?: string | null;
  assignee_username?: string | null;
  due_date?: string | null;
}

export type HandoffAction = 'submit' | 'blocked' | 'return' | 'accept';
export type HandoffState = HandoffAction | 'pending' | 'stale' | 'self';
export interface HandoffItem {
  id: string;
  requirement_id: string;
  requirement_title: string;
  title: string;
  owner: string;
  assignee: string;
  role: 'owner' | 'assignee' | 'self';
  status: HandoffState;
  due_date: string | null;
  updated_at: string;
  test_mode: string | null;
  test_status: string;
  coverage: number | null;
}
export interface HandoffList {
  items: HandoffItem[];
  counts: Partial<Record<HandoffState, number>>;
  total: number;
}
export interface HandoffDetail extends HandoffItem {
  ci: { state: string; stamp: string } | null;
  version: string;
  sequence: number;
  description: string;
  criteria: string[];
  events: {
    sequence: number;
    actor: string;
    action: HandoffAction;
    note: string;
    reference: string;
    criteria: string[];
    test_mode: string | null;
    test_status: string;
    created_at: string;
    current: boolean;
  }[];
}
export interface HandoffWrite {
  version: string;
  sequence: number;
  action: HandoffAction;
  note: string;
  reference?: string;
  checked?: number[];
}

export interface MyTaskItem {
  id: string;
  requirement_id: string;
  requirement_title: string;
  owner_username: string;
  title: string;
  status: TaskStatus;
  priority: RequirementPriority;
  due_date?: string | null;
  is_overdue: boolean;
  updated_at: string;
}

export interface MyTaskListResponse {
  items: MyTaskItem[];
  total: number;
}

export interface RequirementDetail extends Requirement {
  tasks: RequirementTask[];
}

export interface TaskAutoHealResponse {
  task_id: string;
  healed: boolean;
  mode: string;
  status: string;
  coverage_percent?: number | null;
  output: string;
  review_id?: string | null;
  resubmitted: boolean;
  notes: string[];
}

export interface RequirementListResponse {
  items: RequirementSummary[];
  total: number;
}

export interface DecomposeResponse {
  requirement: RequirementDetail;
  model: string;
  is_fallback: boolean;
  generated_at: string;
}

// ---------------------------------------------------------------------------
// Pipeline stage / release gate / versioned release
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// SDD requirement factory: document templates + keyword-generated documents
// ---------------------------------------------------------------------------

export interface SddTemplateSection {
  key: string;
  title: string;
  hint: string;
}

export interface SddTemplate {
  id: string;
  name: string;
  description: string;
  sections: SddTemplateSection[];
  is_system: boolean;
  created_at: string;
  updated_at: string;
}

export interface SddTemplateListResponse {
  items: SddTemplate[];
  total: number;
}

export interface SddDocumentSection {
  key: string;
  title: string;
  content: string;
}

export type SddDocumentStatus = 'draft' | 'generated' | 'converted';

export interface SddDocument {
  id: string;
  title: string;
  keywords: string;
  summary: string;
  sections: SddDocumentSection[];
  status: SddDocumentStatus;
  template_id: string | null;
  template_name: string | null;
  requirement_id: string | null;
  created_at: string;
  updated_at: string;
}

export interface SddDocumentListResponse {
  items: SddDocument[];
  total: number;
}

export interface SddDocumentConvertResponse {
  document_id: string;
  requirement_id: string;
  title: string;
  status: string;
}

// ---------------------------------------------------------------------------
// Model arena (golden eval cases + leaderboard)
// ---------------------------------------------------------------------------

export type EvalPipeline = 'sdd' | 'tests' | 'impl' | 'review';

export interface EvalCase {
  id: string;
  pipeline: EvalPipeline;
  name: string;
  input_text: string;
  expected_text: string;
  quality: string;
  source_type: string;
  source_id: string;
  confirmed: boolean;
  created_at: string;
  updated_at: string;
}

export interface EvalCaseListResponse {
  items: EvalCase[];
  total: number;
}

export interface EvalCaseResult {
  verification_status?: string | null;
  case_id: string;
  name: string;
  passed: boolean;
  detail: string;
  model: string;
  is_fallback: boolean;
  duration_ms: number;
}

export interface EvalRun {
  comparison?: {before: Record<string, number | null>; after: Record<string, number | null>; excluded: number} | null;
  review_metrics?: Record<string, number | null> | null;
  id: string;
  pipeline: EvalPipeline;
  model_used: string;
  is_fallback: boolean;
  total: number;
  passed: number;
  pass_rate: number;
  status: string;
  results: EvalCaseResult[];
  duration_ms: number;
  created_at: string;
}

export interface EvalRunListResponse {
  items: EvalRun[];
  total: number;
}

export interface EvalLeaderboardEntry {
  model: string;
  is_fallback: boolean;
  runs: number;
  avg_pass_rate: number;
  best_pass_rate: number;
  total_cases: number;
  avg_duration_ms: number;
}

export interface EvalLeaderboardResponse {
  items: EvalLeaderboardEntry[];
}

export interface EvalPipelineStat {
  pipeline: EvalPipeline;
  total: number;
  confirmed: number;
}

export interface EvalStats {
  cases_total: number;
  cases_confirmed: number;
  runs_total: number;
  by_pipeline: EvalPipelineStat[];
}

export interface GateCheckItem {
  name: string;
  status: string; // 'pass' | 'fail' | 'warn'（warn 为建议项，不阻塞发布）
  detail: string;
}

export interface GateLatestReview {
  review_id?: string;
  title?: string;
  status?: string;
  verdict?: ReviewVerdict | string | null;
  score?: number | null;
  manual_review_status?: ManualReviewStatus | string | null;
  model_used?: string | null;
}

export interface GateReport {
  requirement_id: string;
  stage: PipelineStage;
  passed: boolean;
  checks: GateCheckItem[];
  blockers: GateCheckItem[];
  latest_review: GateLatestReview | null;
  evaluated_at: string;
}

export interface AdvanceStageResponse {
  advanced: boolean;
  stage: PipelineStage;
  previous_stage?: PipelineStage | null;
  next_stage?: PipelineStage | null;
  reason: string;
}

export interface PipelineSubmitReviewResponse {
  review_id: string;
  title: string;
  status: string;
  stage: PipelineStage;
}

export interface PipelineSubmitPRResponse {
  review_id: string;
  repo: string;
  branch: string;
  pr_number: number;
  pr_url: string;
  files_committed: number;
  title: string;
  stage: PipelineStage;
}

export interface PipelineTestRun {
  task_id: string;
  task_title: string;
  mode: string; // 'sandbox' | 'static_fallback' | 'static'
  status: string; // 'passed' | 'failed' | ...
  coverage_percent?: number | null;
  output?: string;
}

export interface PipelineAutoFlowResponse {
  stage: PipelineStage;
  requirement: RequirementDetail;
  decomposed: boolean;
  tasks_processed: number;
  tasks_completed: number;
  tasks_failed: number;
  test_runs: PipelineTestRun[];
  review_id?: string | null;
  review_status?: string | null;
  notes: string[];
}

export interface RollbackResponse {
  rolled_back_id: string;
  new_deployment_id: string;
  target_version: string;
  new_status: string;
}

// ---------------------------------------------------------------------------
// Team knowledge base (standards / lessons / patterns)
// ---------------------------------------------------------------------------

export type KnowledgeType = 'standard' | 'lesson' | 'pattern';
export type KnowledgeSource = 'human' | 'manual_review' | 'review_issue' | 'tdd_failure';

export interface KnowledgeItem {
  id: string;
  owner_id?: string | null;
  k_type: KnowledgeType;
  title: string;
  content: string;
  source: KnowledgeSource;
  source_ref?: Record<string, unknown> | null;
  usage_count: number;
  enabled: boolean;
  created_at: string;
  updated_at: string;
}

export interface KnowledgeCreatePayload {
  k_type: KnowledgeType;
  title: string;
  content: string;
  enabled?: boolean;
}

export interface KnowledgeUpdatePayload {
  k_type?: KnowledgeType;
  title?: string;
  content?: string;
  enabled?: boolean;
}

export interface KnowledgeListResponse {
  items: KnowledgeItem[];
  total: number;
}

// ---------------------------------------------------------------------------
// Deployments & ops
// ---------------------------------------------------------------------------

export type DeploymentEnv = 'dev' | 'staging' | 'prod';
export type DeploymentStatus =
  | 'pending'
  | 'building'
  | 'testing'
  | 'deploying'
  | 'succeeded'
  | 'failed'
  | 'rolled_back';
export type DeploymentStepStatus = 'pending' | 'running' | 'passed' | 'failed' | 'skipped';

export interface DeploymentStep {
  name: string;
  status: DeploymentStepStatus;
  log: string;
  started_at?: string | null;
  finished_at?: string | null;
}

export interface Deployment {
  id: string;
  owner_id?: string | null;
  title: string;
  requirement_id?: string | null;
  version?: string | null;
  review_id?: string | null;
  gate_summary?: Record<string, unknown> | null;
  host_id?: string | null;
  environment: DeploymentEnv;
  status: DeploymentStatus;
  steps: DeploymentStep[];
  summary?: string | null;
  error_message?: string | null;
  created_at: string;
  completed_at?: string | null;
}

export interface DeploymentListResponse {
  items: Deployment[];
  total: number;
}

export interface OpsOverviewData {
  reviews: {
    total: number;
    completed: number;
    failed: number;
    running: number;
  };
  issues: {
    total: number;
    open: number;
  };
  sdd: {
    total_requirements: number;
    decomposed: number;
    total_tasks: number;
    completed_tasks: number;
    failed_tasks: number;
    pending_tasks: number;
  };
  deployments: {
    total: number;
    running: number;
    succeeded: number;
    failed: number;
  };
  terminal: {
    hosts: number;
    online_hosts: number;
    sessions: number;
    active_sessions: number;
    commands: number;
    blocked_commands: number;
  };
  llm: {
    total_calls: number;
    total_tokens: number;
    total_cost_usd: number;
    fallback_calls: number;
    is_fallback_ratio: number;
  };
  recent_deployments: Deployment[];
}

export interface OpsInsightResponse {
  report_markdown: string;
  model: string;
  is_fallback: boolean;
  generated_at: string;
}

// ---------------------------------------------------------------------------
// AI workspace (Monaco IDE + inline assist)
// ---------------------------------------------------------------------------

export type WorkspaceSourceType = 'general' | 'tdd_impl' | 'tdd_test' | 'autofix' | 'snapshot' | 'github';
export type WorkspaceActionType = 'explain' | 'optimize' | 'fix' | 'comment' | 'custom';
export type WorkspaceImportSlot = 'implementation' | 'test' | 'both';

export interface WorkspaceFile {
  id: string;
  path: string;
  filename: string;
  language: string;
  content: string;
  source_type: WorkspaceSourceType;
  task_id?: string | null;
  requirement_id?: string | null;
  created_at: string;
  updated_at: string;
}

export interface WorkspaceFileListResponse {
  items: WorkspaceFile[];
  total: number;
}

export interface WorkspaceBatchFileItem {
  path: string;
  filename: string;
  language: string;
  content: string;
}

export interface WorkspaceFileBatchPayload {
  files: WorkspaceBatchFileItem[];
}

export interface WorkspaceFileBatchResponse {
  created: number;
  updated: number;
  total: number;
}

export interface WorkspaceTaskImportResponse {
  files: WorkspaceFile[];
  requirement_id?: string | null;
}

export interface WorkspaceFileReviewResponse {
  review_id: string;
  file_id: string;
  filename: string;
}

export interface WorkspaceAssistResult {
  action: WorkspaceActionType;
  content: string;
  code_blocks: string[];
  model: string;
  is_fallback: boolean;
  latency_ms: number;
}

export interface InlineCompletePayload {
  path?: string;
  filename?: string;
  language?: string;
  prefix: string;
  suffix?: string;
}

export interface InlineCompleteResult {
  completion: string;
  model: string;
  is_fallback: boolean;
  latency_ms: number;
}

export interface WorkspaceAnalyzeResult {
  content: string;
  model: string;
  is_fallback: boolean;
  latency_ms: number;
  file_count: number;
  saved_file_id: string | null;
  saved_file_path: string | null;
}

// v0.26.0 @codebase 全库检索
export interface CodebaseHitItem {
  file_id: string;
  path: string;
  filename: string;
  snippet: string;
  score: number;
  mode: 'semantic' | 'keyword' | string;
}

export interface CodebaseSearchResult {
  items: CodebaseHitItem[];
  total: number;
}

export interface CodebaseReindexResult {
  files: number;
  chunks: number;
}

// v0.26.0 项目规则 AGENTS.md（Cursor 平替）
export interface ProjectRulesResult {
  filename: string;
  content: string | null;
  injected_chars: number | null;
  file_id: string | null;
}

// v0.26.0 Composer 多文件编辑（Cursor 平替）
export interface ComposeFileItem {
  original_content: string;
  original_updated_at: string | null;
  path: string;
  filename: string;
  language: string;
  action: string;
  content: string;
  reason: string;
  file_id: string | null;
}

export interface ComposeResult {
  instruction: string;
  files: ComposeFileItem[];
  model: string;
  is_fallback: boolean;
}

export interface ComposePayload {
  instruction: string;
  context_file_ids?: string[];
}

// v0.26.0 Builder 落盘（Trae 平替）：需求级 TDD 产物一键写入目录树
export interface BuilderWriteResult {
  files: WorkspaceFile[];
  requirement_id: string;
  written: number;
  skipped: number;
}

// v0.26.0 智能下一步（Trae 平替）：确定性规则建议链
export interface NextStepItem {
  type: string;
  title: string;
  reason: string;
  task_id: string | null;
  task_order: number | null;
}

export interface NextStepListResponse {
  items: NextStepItem[];
  pipeline_stage: string;
}

// v0.26.0 自定义指令库（Trae 平替）
export interface InstructionItem {
  id: string;
  name: string;
  description: string;
  content: string;
  usage_count: number;
  created_at: string;
  updated_at: string;
}

export interface InstructionListResponse {
  items: InstructionItem[];
  total: number;
}

export interface InstructionCreatePayload {
  name: string;
  description?: string;
  content: string;
}

export interface InstructionUpdatePayload {
  name?: string;
  description?: string;
  content?: string;
}

// v0.26.0 AI 日报/周报（WorkBuddy 平替）
export interface ReportItem {
  id: string;
  period: string;
  report_date: string;
  content: string;
  stats: Record<string, number>;
  model_used: string;
  is_fallback: boolean;
  created_at: string;
  updated_at: string;
}

export interface ReportListResponse {
  items: ReportItem[];
  total: number;
}

export interface ReportGenerateResponse {
  item: ReportItem;
}

export interface ReportGeneratePayload {
  period?: string;
  date?: string;
}

// ---------------------------------------------------------------------------
// Smart terminal (Chaterm-style SSH workspace)
// ---------------------------------------------------------------------------

export type TerminalHostStatus = 'unknown' | 'online' | 'offline';
export type TerminalRiskLevel = 'safe' | 'confirm' | 'dangerous';
export type TerminalPlanStatus = 'draft' | 'running' | 'completed' | 'failed' | 'cancelled';

export interface TerminalHost {
  id: string;
  name: string;
  host: string;
  port: number;
  username: string;
  auth_type?: TerminalAuthType;
  label: string;
  status: TerminalHostStatus;
  status_detail: string;
  last_checked_at: string | null;
  created_at: string;
}

export type TerminalAuthType = 'password' | 'key';

export interface TerminalHostPayload {
  name: string;
  host: string;
  port?: number;
  username: string;
  auth_type?: TerminalAuthType;
  password?: string;
  private_key?: string;
  label?: string;
}

export interface TerminalHostUpdatePayload {
  name?: string;
  port?: number;
  username?: string;
  auth_type?: TerminalAuthType;
  password?: string;
  private_key?: string;
  label?: string;
}

export interface TerminalSnippet {
  id: string;
  title: string;
  command: string;
  description: string;
  created_at: string;
  updated_at: string;
}

export interface TerminalSnippetPayload {
  title: string;
  command: string;
  description?: string;
}

export interface TerminalSnippetListResponse {
  items: TerminalSnippet[];
  total: number;
}

// ---------------- skill center ----------------

export type SkillCategory = 'chat' | 'terminal' | 'universal';

export interface Skill {
  id: string;
  name: string;
  description: string;
  category: SkillCategory;
  prompt: string;
  is_enabled: boolean;
  source: string;
  usage_count: number;
  feedback_useful: number;
  feedback_not_useful: number;
  version: number;
  created_at: string;
  updated_at: string;
}

export interface SkillPayload {
  name?: string;
  description?: string;
  category?: SkillCategory;
  prompt?: string;
  is_enabled?: boolean;
}

export interface SkillCreatePayload {
  name: string;
  description?: string;
  category?: SkillCategory;
  prompt: string;
}

export interface SkillListResponse {
  items: Skill[];
  total: number;
}

export interface SkillEvolutionSummary {
  created: number;
  disabled: number;
  scanned_commands: number;
  message: string;
}

export interface SkillEvolutionLogItem {
  id: string;
  skill_id: string | null;
  skill_name: string;
  event: string;
  reason: string;
  detail: string;
  created_at: string;
}

export interface SkillEvolutionLogListResponse {
  items: SkillEvolutionLogItem[];
  total: number;
}

export interface SkillDeleteResponse {
  deleted: boolean;
  id: string;
}

export interface SkillExportItem {
  name: string;
  description: string;
  category: SkillCategory;
  prompt: string;
  is_enabled: boolean;
}

export interface SkillExportBundle {
  version: number;
  exported_at: string;
  total: number;
  skills: SkillExportItem[];
}

export interface SkillImportResponse {
  imported: number;
  skipped: number;
  skipped_names: string[];
}

// ---------------- agent platform ----------------

export type AgentSource = 'preset' | 'custom' | 'market';

export interface AgentItem {
  key: string;
  name: string;
  icon: string;
  description: string;
  system_prompt: string;
  tools: string[];
  source: AgentSource;
  slug?: string;
  profile_id: string | null;
  is_enabled: boolean;
}

export interface AgentListResponse {
  items: AgentItem[];
  total: number;
}

export interface AgentProfileItem {
  id: string;
  name: string;
  description: string;
  icon: string;
  system_prompt: string;
  tools: string[];
  source: AgentSource;
  market_slug: string;
  is_enabled: boolean;
  created_at: string;
  updated_at: string;
}

export interface AgentCreateRequest {
  name: string;
  description?: string;
  icon?: string;
  system_prompt: string;
  tools?: string[];
  slug?: string;
  callable_by_others?: boolean;
  when_to_call?: string;
}

export interface AgentGenerateDraftRequest {
  goal: string;
  provider_id?: string | null;
}

export interface AgentGenerateDraftResponse {
  name: string;
  slug: string;
  icon: string;
  description: string;
  when_to_call: string;
  system_prompt: string;
  model: string;
  is_fallback: boolean;
}

// ---------------- plugin marketplace ----------------

export type MarketSort = 'popular' | 'newest' | 'name';

export interface MarketCategoryItem {
  key: string;
  label: string;
}

export interface MarketSkillSpec {
  name: string;
  description: string;
  category: SkillCategory;
  prompt: string;
}

export interface MarketAgentSpec {
  system_prompt: string;
  tools: string[];
}

export interface MarketPluginItem {
  slug: string;
  name: string;
  description: string;
  category: string;
  category_label: string;
  author: string;
  version: string;
  icon: string;
  tags: string[];
  featured: boolean;
  install_count: number;
  skill_count: number;
  type: 'skill' | 'agent';
  installed: boolean;
  enabled: boolean | null;
  installed_version: string | null;
  update_available: boolean;
  agent_id: string | null;
}

export interface MarketPluginDetail extends MarketPluginItem {
  skills: MarketSkillSpec[];
  agent: MarketAgentSpec | null;
}

export interface MarketListResponse {
  items: MarketPluginItem[];
  total: number;
  categories: MarketCategoryItem[];
}

export interface MarketInstallItem {
  id: string;
  plugin_slug: string;
  plugin_name: string;
  plugin_version: string;
  is_enabled: boolean;
  skill_count: number;
  update_available: boolean;
  type: 'skill' | 'agent';
  agent_id: string | null;
  created_at: string;
  updated_at: string;
}

export interface MarketInstallListResponse {
  items: MarketInstallItem[];
  total: number;
}

export interface MarketInstallResponse {
  install: MarketInstallItem;
  created_skills: Skill[];
  created_agent: AgentItem | null;
  replaced: boolean;
}

export interface MarketUninstallResponse {
  deleted: boolean;
  id: string;
  removed_skills: number;
}

export interface MarketSearchResponse {
  items: MarketPluginItem[];
  used_ai: boolean;
  message: string;
}

// ---------------- Notification / alert center ----------------

export type NotificationType = 'info' | 'success' | 'warning' | 'critical';

export interface NotificationItem {
  id: string;
  type: NotificationType;
  title: string;
  body: string;
  source: string;
  is_read: boolean;
  created_at: string;
}

export interface NotificationListResponse {
  items: NotificationItem[];
  total: number;
  unread: number;
}

export interface NotificationReadAllResponse {
  updated: number;
}

export interface NotificationDeleteResponse {
  id: string;
  deleted: boolean;
}

export interface NotificationClearReadResponse {
  deleted: number;
}

// ---------------- BYOK LLM providers ----------------

export interface LLMProvider {
  id: string;
  name: string;
  base_url: string;
  model: string;
  api_key_masked: string;
  input_cost_per_1m: number;
  output_cost_per_1m: number;
  is_active: boolean;
  last_tested_at: string | null;
  last_test_status: string;
  last_test_detail: string;
  created_at: string;
  updated_at: string;
}

export interface LLMProviderCreatePayload {
  name: string;
  base_url: string;
  api_key?: string;
  model: string;
  input_cost_per_1m?: number;
  output_cost_per_1m?: number;
  is_active?: boolean;
}

export interface LLMProviderPayload {
  name?: string;
  base_url?: string;
  api_key?: string;
  model?: string;
  input_cost_per_1m?: number;
  output_cost_per_1m?: number;
  is_active?: boolean;
}

export interface LLMProviderListResponse {
  items: LLMProvider[];
  total: number;
}

export interface LLMProviderTestResponse {
  ok: boolean;
  latency_ms: number;
  detail: string;
}

export interface LLMProviderActiveResponse {
  source: 'user' | 'global';
  name: string;
  model: string;
  base_url: string;
  /** False = no usable model; all AI features run in deterministic fallback mode. */
  configured: boolean;
}

export interface TerminalHostListResponse {
  items: TerminalHost[];
  total: number;
}

export interface TerminalHostTestResponse {
  ok: boolean;
  detail: string;
  kernel: string;
  server_version: string;
  latency_ms: number;
}

export interface TerminalCommandRunResult {
  executed: boolean;
  risk_level: TerminalRiskLevel | string;
  risk_reason: string;
  exit_code: number | null;
  stdout: string;
  stderr: string;
  output: string;
}

export interface TerminalCommandAuditItem {
  id: string;
  host_id: string;
  session_id: string | null;
  command: string;
  source: string;
  risk_level: TerminalRiskLevel | string;
  result_action: string;
  exit_code: number | null;
  output_excerpt: string;
  created_at: string;
}

export interface TerminalCommandAuditListResponse {
  items: TerminalCommandAuditItem[];
  total: number;
}

export interface TerminalPlanStep {
  command: string;
  explanation: string;
}

export interface TerminalPlan {
  id: string;
  host_id: string;
  goal: string;
  steps: TerminalPlanStep[];
  status: TerminalPlanStatus;
  executed_index: number;
  model: string;
  is_fallback: boolean;
  created_at: string;
  updated_at: string;
}

export interface TerminalPlanRunResult {
  status: TerminalPlanStatus;
  executed_index: number;
  stopped_at_command: string | null;
  stopped_reason: string;
  last_output: string;
  commands: TerminalCommandRunResult[];
}

export interface TerminalExplainResult {
  explanation: string;
  risk_level: TerminalRiskLevel | string;
  risk_reason: string;
  model: string;
  is_fallback: boolean;
}

export interface TerminalSuggestResult {
  suggestions: string[];
  model: string;
  is_fallback: boolean;
}
