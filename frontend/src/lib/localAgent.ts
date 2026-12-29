/**
 * Unified client for local command & Git execution across ALL Argus AI modes:
 * 1. Full Electron desktop (`window.argusDesktop`) -> native streaming IPC (zero setup)
 * 2. Standalone installer (`window.argusStandalone`) -> native streaming IPC (zero setup)
 * 3. Same-origin local backend (`/api/local-agent/*`) -> built-in FastAPI execution in local/dev/desktop mode (zero setup!)
 * 4. Optional external companion (`python tools/local_agent.py`) -> fallback only when connected to a remote production server.
 */

import { getDesktopBridge, getStandaloneBridge, type DesktopTermStreamEvent } from './desktopBridge';

const DEFAULT_PORT = 8765;
const PORT_STORAGE_KEY = 'argus_local_agent_port';
const PING_TIMEOUT_MS = 1800;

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
  mode?: 'desktop-native' | 'standalone-native' | 'backend-local' | 'companion';
  nativeDesktop?: boolean;
}

type TransportKind = 'desktop' | 'standalone' | 'backend' | 'companion';
let detectedTransport: TransportKind | null = null;

export function getCompanionPort(): number {
  if (typeof window === 'undefined') return DEFAULT_PORT;
  try {
    const raw = Number(window.localStorage.getItem(PORT_STORAGE_KEY));
    if (Number.isInteger(raw) && raw >= 1024 && raw <= 65535) return raw;
  } catch {
    // ignore
  }
  return DEFAULT_PORT;
}

export function setCompanionPort(port: number): void {
  if (typeof window === 'undefined') return;
  if (!Number.isInteger(port) || port < 1024 || port > 65535) return;
  try {
    window.localStorage.setItem(PORT_STORAGE_KEY, String(port));
  } catch {
    // ignore
  }
}

function companionBase(): string {
  return `http://127.0.0.1:${getCompanionPort()}`;
}

function authHeader(): Record<string, string> {
  if (typeof window === 'undefined') return {};
  try {
    const token = window.localStorage.getItem('argus_token');
    if (token) return { Authorization: `Bearer ${token}` };
  } catch {
    // ignore
  }
  return {};
}

async function pingBackendLocal(): Promise<AgentInfo | null> {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), PING_TIMEOUT_MS);
    const res = await fetch('/api/local-agent/ping', {
      headers: authHeader(),
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (!res.ok) return null;
    const body = (await res.json()) as AgentInfo;
    if (body && body.ok) {
      return { ...body, mode: 'backend-local' };
    }
    return null;
  } catch {
    return null;
  }
}

async function pingExternalCompanion(): Promise<AgentInfo | null> {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), PING_TIMEOUT_MS);
    const res = await fetch(`${companionBase()}/ping`, { signal: controller.signal });
    clearTimeout(timer);
    if (!res.ok) return null;
    const body = (await res.json()) as AgentInfo;
    return body && body.ok ? { ...body, mode: 'companion' } : null;
  } catch {
    return null;
  }
}

/** Detect the best available local execution engine automatically. */
export async function pingAgent(): Promise<AgentInfo | null> {
  if (getDesktopBridge()) {
    detectedTransport = 'desktop';
    return {
      ok: true,
      version: 'desktop-native',
      mode: 'desktop-native',
      nativeDesktop: true,
    };
  }
  if (getStandaloneBridge()) {
    detectedTransport = 'standalone';
    return {
      ok: true,
      version: 'standalone-native',
      mode: 'standalone-native',
      nativeDesktop: true,
    };
  }

  // Zero-setup built-in backend local agent (works in local dev / single-machine / desktop serve.py)
  const backendInfo = await pingBackendLocal();
  if (backendInfo) {
    detectedTransport = 'backend';
    return backendInfo;
  }

  // Fallback for remote cloud deployments: user-run local companion on 127.0.0.1:<port>
  const companionInfo = await pingExternalCompanion();
  if (companionInfo) {
    detectedTransport = 'companion';
    return companionInfo;
  }

  detectedTransport = null;
  return null;
}

async function postBackend<T>(path: string, payload: Record<string, unknown>): Promise<T> {
  const res = await fetch(`/api/local-agent${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...authHeader() },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    let detail = `HTTP ${res.status}`;
    try {
      const errBody = (await res.json()) as { detail?: string };
      if (errBody?.detail) detail = errBody.detail;
    } catch {
      // ignore
    }
    throw new Error(detail);
  }
  return (await res.json()) as T;
}

async function postCompanion<T>(path: string, payload: Record<string, unknown>): Promise<T> {
  const res = await fetch(`${companionBase()}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    throw new Error(`local agent ${path} failed: HTTP ${res.status}`);
  }
  return (await res.json()) as T;
}

async function resolveTransport(): Promise<TransportKind> {
  if (getDesktopBridge()) return 'desktop';
  if (getStandaloneBridge()) return 'standalone';
  if (detectedTransport) return detectedTransport;
  const info = await pingAgent();
  if (info && detectedTransport) return detectedTransport;
  return 'companion';
}

/** Run a shell command in the given project directory. */
export async function execCommand(command: string, cwd: string): Promise<ExecResult> {
  const transport = await resolveTransport();
  if (transport === 'desktop') return getDesktopBridge()!.terminal.exec(command, cwd);
  if (transport === 'standalone') return getStandaloneBridge()!.terminal.exec(command, cwd);
  if (transport === 'backend') return postBackend<ExecResult>('/exec', { command, cwd });
  return postCompanion<ExecResult>('/exec', { command, cwd });
}

export function supportsStreamingTerminal(): boolean {
  return getDesktopBridge() !== null || getStandaloneBridge() !== null;
}

export function startStreamCommand(
  sessionId: string,
  command: string,
  cwd: string,
): Promise<{ ok: boolean; pid: number }> {
  const desktop = getDesktopBridge();
  if (desktop) return desktop.terminal.startStream(sessionId, command, cwd);
  const standalone = getStandaloneBridge();
  if (standalone) return standalone.terminal.startStream(sessionId, command, cwd);
  return Promise.reject(new Error('Streaming terminal requires desktop app'));
}

export function writeStreamInput(
  sessionId: string,
  data: string,
): Promise<{ ok: boolean; error?: string }> {
  const desktop = getDesktopBridge();
  if (desktop) return desktop.terminal.writeStream(sessionId, data);
  const standalone = getStandaloneBridge();
  if (standalone) return standalone.terminal.writeStream(sessionId, data);
  return Promise.resolve({ ok: false, error: 'Requires desktop app' });
}

export function killStreamCommand(sessionId: string): Promise<{ ok: boolean; killed: boolean }> {
  const desktop = getDesktopBridge();
  if (desktop) return desktop.terminal.killStream(sessionId);
  const standalone = getStandaloneBridge();
  if (standalone) return standalone.terminal.killStream(sessionId);
  return Promise.resolve({ ok: true, killed: false });
}

export function subscribeStreamEvents(
  callback: (event: DesktopTermStreamEvent) => void,
): () => void {
  const desktop = getDesktopBridge();
  if (desktop) return desktop.terminal.onStreamEvent(callback);
  const standalone = getStandaloneBridge();
  if (standalone) return standalone.terminal.onStreamEvent(callback);
  return () => {};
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
  | 'merge'
  | 'merge_abort'
  | 'merge_continue'
  | 'pull'
  | 'pull_merge'
  | 'push';

export async function runGit(
  action: GitAction,
  cwd: string,
  extra?: Record<string, unknown>,
): Promise<ExecResult> {
  const transport = await resolveTransport();
  if (transport === 'desktop') return getDesktopBridge()!.git.run(action, cwd, extra);
  if (transport === 'standalone') return getStandaloneBridge()!.git.run(action, cwd, extra);
  if (transport === 'backend') return postBackend<ExecResult>('/git', { action, cwd, ...extra });
  return postCompanion<ExecResult>('/git', { action, cwd, ...extra });
}

/** Command to show in the remote-server web-mode onboarding card. */
export function getAgentStartCommand(port = getCompanionPort()): string {
  return port === DEFAULT_PORT
    ? 'python tools/local_agent.py'
    : `python tools/local_agent.py ${port}`;
}

export const AGENT_START_COMMAND = 'python tools/local_agent.py';
