/**
 * Client for the optional Argus Local Agent (tools/local_agent.py).
 *
 * The agent runs on the user's machine (127.0.0.1:8765) and gives the
 * workspace embedded-terminal and Git capabilities against the real
 * project directory, which the browser sandbox cannot reach directly.
 */

const DEFAULT_BASE = 'http://127.0.0.1:8765';
const PING_TIMEOUT_MS = 1500;

export interface ExecResult {
  ok: boolean;
  stdout: string;
  stderr: string;
  returncode: number;
}

export interface AgentInfo {
  ok: boolean;
  version: string;
  python?: string;
}

function agentBase(): string {
  return DEFAULT_BASE;
}

/** Detect whether the local agent is currently running. */
export async function pingAgent(): Promise<AgentInfo | null> {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), PING_TIMEOUT_MS);
    const res = await fetch(`${agentBase()}/ping`, { signal: controller.signal });
    clearTimeout(timer);
    if (!res.ok) return null;
    const body = (await res.json()) as AgentInfo;
    return body.ok ? body : null;
  } catch {
    return null;
  }
}

async function post<T>(path: string, payload: Record<string, unknown>): Promise<T> {
  const res = await fetch(`${agentBase()}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    throw new Error(`local agent ${path} failed: HTTP ${res.status}`);
  }
  return (await res.json()) as T;
}

/** Run a shell command in the given project directory. */
export function execCommand(command: string, cwd: string): Promise<ExecResult> {
  return post<ExecResult>('/exec', { command, cwd });
}

export type GitAction =
  | 'status'
  | 'diff'
  | 'diff_unstaged'
  | 'log'
  | 'stage'
  | 'commit'
  | 'branch'
  | 'checkout';

export function runGit(action: GitAction, cwd: string, extra?: Record<string, unknown>): Promise<ExecResult> {
  return post<ExecResult>('/git', { action, cwd, ...extra });
}

/** Command to show in the onboarding card. */
export const AGENT_START_COMMAND = 'python tools/local_agent.py';
