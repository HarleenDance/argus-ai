export type MemberRole = 'viewer' | 'editor';
export type ProjectRole = 'owner' | MemberRole;
export type NoteKind = 'standard' | 'decision';

export interface ProjectCard {
  archived: string | null;
  id: string;
  name: string;
  summary: string;
  role: ProjectRole;
  members: number;
  shared: number;
}

export interface SharedTask {
  id: string;
  title: string;
  criteria: string[];
  due: string | null;
  assignee: string | null;
  handoff: 'self' | 'unassigned' | 'pending' | 'submit' | 'return' | 'accept' | 'blocked' | 'stale';
  participant: boolean;
  mode: string | null;
  test: string;
  completed: boolean;
  signals: string[];
}

export interface SharedRequirement {
  id: string;
  title: string;
  description: string;
  priority: 'low' | 'medium' | 'high';
  stage: string;
  owner: string;
  own: boolean;
  tasks: SharedTask[];
  labels: string[];
  signals: string[];
  review: null | { status: string; verdict: string | null; manual: string | null; fallback: boolean; high: number };
}

export interface TeamProject extends Omit<ProjectCard, 'members' | 'shared'> {
  as_of: string;
  members: { id: string; username: string; department: string | null; role: ProjectRole; me: boolean; active: boolean }[];
  notes: { id: string; title: string; kind: NoteKind; body: string; author: string; own: boolean; created_at: string; version: number }[];
  ci: { source: string | null; watched: string[]; outdated: string[]; state: string; stamp: string; verify_live: boolean };
  channels: string[];
  items: SharedRequirement[];
  stats: { requirements: number; tasks: number; paired: number; accepted: number; measured: number };
  agenda: { label: string; count: number; action: string }[];
}

export interface MeetingAdvice {
  suggestions: string[];
  fallback: boolean;
  as_of: string;
}

export type AuditPage = { items: { id: number; actor: string; action: string; subject: string; at: string }[]; more: boolean };
export type OrgInfo = { members: { username: string; path: string }[]; runner: string; audit: AuditPage };
export type QAJob = {
  source_changed: boolean;
  id: string; title: string; rid: string; checkpoint: number; updated_at: string; error: string;
  status: 'queued' | 'running' | 'paused' | 'completed' | 'cancelled' | 'failed' | 'stale';
  outputs: { step: string; fallback: boolean; items: { scenario: string; steps: string; expected: string }[] }[];
};
export type ProjectAnswer = {
  sources: { id: string; title: string; body: string; superseded_version: number | null }[]; fallback: boolean; answer: string; citations: number[];
};
export type NoteHistory = { version: number; title: string; body: string; superseded_at: string }[];
export type BotPreview = { channel: string; text: string; digest: string };
