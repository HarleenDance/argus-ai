/**
 * Pure helpers for the workspace agent chat loop.
 * Tool execution itself lives in WorkspacePage (needs FsApi/localAgent access);
 * this module only carries protocol constants and the diff helper.
 */

export const MAX_AGENT_STEPS = 6;

export const AGENT_TOOL_READ = 'read_file';
export const AGENT_TOOL_WRITE = 'write_file';
export const AGENT_TOOL_COMMAND = 'run_command';

export const TOOL_LABELS: Record<string, string> = {
  read_file: '读取文件',
  write_file: '修改文件',
  run_command: '执行命令',
};

/** Max characters of a tool output fed back to the model. */
export const TOOL_OUTPUT_LIMIT = 6000;

export interface ToolExecution {
  ok: boolean;
  output: string;
}

export interface PendingFileChange {
  path: string;
  content: string;
  oldContent: string;
  status: 'pending' | 'applied' | 'rejected';
}

export function truncateForModel(text: string, limit: number = TOOL_OUTPUT_LIMIT): string {
  if (text.length <= limit) return text;
  return `${text.slice(0, limit)}\n...（输出已截断，共 ${text.length} 字符）`;
}

/**
 * Minimal line-based unified diff (common prefix/suffix, single hunk).
 * Good enough for "old vs proposed full-file" previews.
 */
export function computeUnifiedDiff(oldText: string, newText: string): string {
  const oldLines = oldText.length ? oldText.split('\n') : [];
  const newLines = newText.length ? newText.split('\n') : [];

  let start = 0;
  while (
    start < oldLines.length &&
    start < newLines.length &&
    oldLines[start] === newLines[start]
  ) {
    start += 1;
  }

  let endOld = oldLines.length;
  let endNew = newLines.length;
  while (
    endOld > start &&
    endNew > start &&
    oldLines[endOld - 1] === newLines[endNew - 1]
  ) {
    endOld -= 1;
    endNew -= 1;
  }

  if (start === endOld && start === endNew) return '';

  const removed = oldLines.slice(start, endOld);
  const added = newLines.slice(start, endNew);
  const lines: string[] = [
    `@@ -${start + 1},${Math.max(endOld - start, 0)} +${start + 1},${Math.max(endNew - start, 0)} @@`,
  ];
  removed.forEach((line) => lines.push(`-${line}`));
  added.forEach((line) => lines.push(`+${line}`));
  return lines.join('\n');
}

/** Normalize a model-provided path to forward slashes without leading "./". */
export function normalizeToolPath(path: string): string {
  return path.trim().replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '');
}
