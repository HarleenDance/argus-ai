/**
 * Pure Git merge conflict marker parser & resolver.
 * Supports standard 2-way (<<<<<<< / ======= / >>>>>>>) and diff3 3-way
 * (<<<<<<< / ||||||| / ======= / >>>>>>>) conflict blocks while preserving CRLF/LF.
 */

export interface GitConflictBlock {
  /** Zero-based index within the file. */
  index: number;
  /** 1-based line numbers matching Monaco Editor coordinates. */
  startLine: number;
  baseLine: number | null;
  sepLine: number;
  endLine: number;
  currentLabel: string;
  incomingLabel: string;
  currentLines: string[];
  baseLines: string[] | null;
  incomingLines: string[];
  rawText: string;
}

export type ConflictResolutionChoice = 'current' | 'incoming' | 'both' | 'both_reverse' | 'custom';

const UNMERGED_CODES = new Set(['UU', 'AA', 'DD', 'AU', 'UA', 'DU', 'UD']);

/** Returns true when a `git status --porcelain=v1` 2-char status code indicates a merge conflict. */
export function isConflictStatusCode(code: string): boolean {
  return UNMERGED_CODES.has(code);
}

function detectEol(text: string): '\r\n' | '\n' {
  return text.includes('\r\n') ? '\r\n' : '\n';
}

function splitLinesPreserve(text: string): { lines: string[]; eol: '\r\n' | '\n' } {
  const eol = detectEol(text);
  const normalized = eol === '\r\n' ? text.replace(/\r\n/g, '\n') : text;
  return { lines: normalized.split('\n'), eol };
}

/** Parse all well-formed Git conflict blocks inside a source file buffer. */
export function parseGitConflicts(content: string): GitConflictBlock[] {
  if (!content || !content.includes('<<<<<<<')) return [];
  const { lines, eol } = splitLinesPreserve(content);
  const blocks: GitConflictBlock[] = [];

  let i = 0;
  while (i < lines.length) {
    const startMatch = /^<{7}(?:\s+(.*))?$/.exec(lines[i]);
    if (!startMatch) {
      i += 1;
      continue;
    }

    const startIdx = i;
    const currentLabel = (startMatch[1] || 'HEAD').trim() || 'HEAD';
    let baseIdx: number | null = null;
    let sepIdx = -1;
    let endIdx = -1;

    for (let j = startIdx + 1; j < lines.length; j += 1) {
      if (/^<{7}(?:\s|$)/.test(lines[j])) {
        // Nested or malformed start before closing previous block -> restart at inner marker
        break;
      }
      if (baseIdx === null && sepIdx === -1 && /^\|{7}(?:\s|$)/.test(lines[j])) {
        baseIdx = j;
        continue;
      }
      if (sepIdx === -1 && /^={7}\s*$/.test(lines[j])) {
        sepIdx = j;
        continue;
      }
      if (sepIdx !== -1 && /^>{7}(?:\s+(.*))?$/.test(lines[j])) {
        endIdx = j;
        break;
      }
    }

    if (sepIdx !== -1 && endIdx !== -1) {
      const endMatch = /^>{7}(?:\s+(.*))?$/.exec(lines[endIdx]);
      const incomingLabel = (endMatch?.[1] || 'Incoming').trim() || 'Incoming';
      const currentEnd = baseIdx !== null ? baseIdx : sepIdx;
      const currentLines = lines.slice(startIdx + 1, currentEnd);
      const baseLines = baseIdx !== null ? lines.slice(baseIdx + 1, sepIdx) : null;
      const incomingLines = lines.slice(sepIdx + 1, endIdx);

      blocks.push({
        index: blocks.length,
        startLine: startIdx + 1,
        baseLine: baseIdx !== null ? baseIdx + 1 : null,
        sepLine: sepIdx + 1,
        endLine: endIdx + 1,
        currentLabel,
        incomingLabel,
        currentLines,
        baseLines,
        incomingLines,
        rawText: lines.slice(startIdx, endIdx + 1).join(eol),
      });
      i = endIdx + 1;
    } else {
      i += 1;
    }
  }

  return blocks;
}

function replacementLinesFor(
  block: GitConflictBlock,
  choice: ConflictResolutionChoice,
  customCode?: string,
): string[] {
  if (choice === 'current') return block.currentLines;
  if (choice === 'incoming') return block.incomingLines;
  if (choice === 'both') return [...block.currentLines, ...block.incomingLines];
  if (choice === 'both_reverse') return [...block.incomingLines, ...block.currentLines];
  const normalized = (customCode ?? '').replace(/\r\n/g, '\n');
  return normalized.length === 0 ? [] : normalized.split('\n');
}

/** Resolve a single conflict block by its 0-based index and return the updated file text. */
export function resolveConflictBlock(
  content: string,
  conflictIndex: number,
  choice: ConflictResolutionChoice,
  customCode?: string,
): string {
  const blocks = parseGitConflicts(content);
  const target = blocks[conflictIndex];
  if (!target) return content;

  const { lines, eol } = splitLinesPreserve(content);
  const replacement = replacementLinesFor(target, choice, customCode);
  const nextLines = [
    ...lines.slice(0, target.startLine - 1),
    ...replacement,
    ...lines.slice(target.endLine),
  ];
  return nextLines.join(eol);
}

/** Resolve all conflict blocks in the file with a uniform strategy (current / incoming / both). */
export function resolveAllConflicts(
  content: string,
  choice: 'current' | 'incoming' | 'both',
): string {
  const blocks = parseGitConflicts(content);
  if (blocks.length === 0) return content;

  const { lines, eol } = splitLinesPreserve(content);
  const out: string[] = [];
  let cursor = 0;
  for (const block of blocks) {
    out.push(...lines.slice(cursor, block.startLine - 1));
    out.push(...replacementLinesFor(block, choice));
    cursor = block.endLine;
  }
  out.push(...lines.slice(cursor));
  return out.join(eol);
}

/** Build a focused prompt for the Workspace AI Assistant to intelligently merge one conflict block. */
export function buildAiConflictMergePrompt(
  relPath: string,
  content: string,
  block: GitConflictBlock,
): string {
  const { lines } = splitLinesPreserve(content);
  const beforeCtx = lines.slice(Math.max(0, block.startLine - 11), block.startLine - 1).join('\n');
  const afterCtx = lines.slice(block.endLine, Math.min(lines.length, block.endLine + 10)).join('\n');
  const currentCode = block.currentLines.join('\n');
  const incomingCode = block.incomingLines.join('\n');

  return [
    `请帮我智能合并文件 \`${relPath}\` 第 ${block.startLine}-${block.endLine} 行的 Git 合并冲突，在保证语法正确和逻辑自洽的前提下尽量保留双方的有效改动，直接给出合并后的完整代码块（不要保留任何 \`<<<<<<<\` / \`=======\` / \`>>>>>>>\` 冲突标记）：`,
    beforeCtx ? `\n冲突前上下文：\n\`\`\`\n${beforeCtx}\n\`\`\`` : '',
    `\n当前分支（${block.currentLabel}）：\n\`\`\`\n${currentCode}\n\`\`\``,
    `\n传入分支（${block.incomingLabel}）：\n\`\`\`\n${incomingCode}\n\`\`\``,
    afterCtx ? `\n冲突后上下文：\n\`\`\`\n${afterCtx}\n\`\`\`` : '',
  ]
    .filter(Boolean)
    .join('\n');
}
