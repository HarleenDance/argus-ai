/**
 * Client for local command & Git execution:
 * - In Electron desktop mode: uses native IPC (zero setup, no external agent process needed).
 * - In standard Web browser mode: falls back to the optional local companion (tools/local_agent.py).
 */

import { getDesktopBridge, type DesktopTermStreamEvent } from './desktopBridge';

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
  nativeDesktop?: boolean;
}

function agentBase(): string {
  return DEFAULT_BASE;
}

/** Detect whether local execution is ready (always true in Electron desktop mode). */
export async function pingAgent(): Promise<AgentInfo | null> {
  const desktop = getDesktopBridge();
  if (desktop) {
    return {
      ok: true,
      version: 'desktop-native',
      nativeDesktop: true,
    };
  }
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
  const desktop = getDesktopBridge();
  if (desktop) {
    return desktop.terminal.exec(command, cwd);
  }
  return post<ExecResult>('/exec', { command, cwd });
}

export function supportsStreamingTerminal(): boolean {
  return getDesktopBridge() !== null;
}

export function startStreamCommand(
  sessionId: string,
  command: string,
  cwd: string,
): Promise<{ ok: boolean; pid: number }> {
  const desktop = getDesktopBridge();
  if (!desktop) {
    return Promise.reject(new Error('Streaming terminal requires desktop app'));
  }
  return desktop.terminal.startStream(sessionId, command, cwd);
}

export function writeStreamInput(
  sessionId: string,
  data: string,
): Promise<{ ok: boolean; error?: string }> {
  const desktop = getDesktopBridge();
  if (!desktop) {
    return Promise.resolve({ ok: false, error: 'Requires desktop app' });
  }
  return desktop.terminal.writeStream(sessionId, data);
}

export function killStreamCommand(sessionId: string): Promise<{ ok: boolean; killed: boolean }> {
  const desktop = getDesktopBridge();
  if (!desktop) {
    return Promise.resolve({ ok: true, killed: false });
  }
  return desktop.terminal.killStream(sessionId);
}

export function subscribeStreamEvents(
  callback: (event: DesktopTermStreamEvent) => void,
): () => void {
  const desktop = getDesktopBridge();
  if (!desktop) return () => {};
  return desktop.terminal.onStreamEvent(callback);
}

export type GitAction =
  | 'status'
  | 'diff'
  | 'diff_unstaged'
  | 'diff_file'
  | 'show_head'
  | 'log'
  | 'stage'
  | 'stage_file'
  | 'unstage_file'
  | 'discard_file'
  | 'commit'
  | 'branch'
  | 'checkout'
  | 'pull'
  | 'push';

export function runGit(
  action: GitAction,
  cwd: string,
  extra?: Record<string, unknown>,
): Promise<ExecResult> {
  const desktop = getDesktopBridge();
  if (desktop) {
    return desktop.git.run(action, cwd, extra);
  }
  return post<ExecResult>('/git', { action, cwd, ...extra });
}

/** Command to show in the web-mode onboarding card. */
export const AGENT_START_COMMAND = 'python tools/local_agent.py';
