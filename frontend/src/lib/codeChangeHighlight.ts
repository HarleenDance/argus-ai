/**
 * Lightweight line-diff computation for AI code change cards & Monaco inline highlights.
 */

export interface CodeChangeLine {
  kind: 'context' | 'added' | 'removed';
  text: string;
  oldLine?: number;
  newLine?: number;
}

export interface CodeChangeSummary {
  addedCount: number;
  removedCount: number;
  /** 1-based line numbers in the CURRENT editor buffer that will be modified or deleted. */
  modifiedEditorLines: number[];
  removedEditorLines: number[];
  /** Compact diff rows for visual preview cards. */
  lines: CodeChangeLine[];
}

export function computeCodeChangeSummary(
  originalText: string,
  proposedText: string,
  editorLineOffset = 1,
): CodeChangeSummary {
  const oldLines = originalText.split(/\r?\n/);
  const newLines = proposedText.split(/\r?\n/);

  // Cap DP table size on huge files so UI never freezes (O(N*M) guard -> O(N) fallback)
  if (oldLines.length * newLines.length > 220_000) {
    const maxLen = Math.max(oldLines.length, newLines.length);
    const modifiedEditorLines: number[] = [];
    const lines: CodeChangeLine[] = [];
    let addedCount = 0;
    let removedCount = 0;
    for (let i = 0; i < maxLen; i += 1) {
      const a = oldLines[i];
      const b = newLines[i];
      if (a === b && a !== undefined) {
        lines.push({ kind: 'context', text: a, oldLine: i + editorLineOffset, newLine: i + editorLineOffset });
      } else {
        if (a !== undefined) {
          removedCount += 1;
          modifiedEditorLines.push(i + editorLineOffset);
          lines.push({ kind: 'removed', text: a, oldLine: i + editorLineOffset });
        }
        if (b !== undefined) {
          addedCount += 1;
          lines.push({ kind: 'added', text: b, newLine: i + editorLineOffset });
        }
      }
    }
    return { addedCount, removedCount, modifiedEditorLines, removedEditorLines: [], lines };
  }

  const m = oldLines.length;
  const n = newLines.length;
  const dp: Uint32Array[] = Array.from({ length: m + 1 }, () => new Uint32Array(n + 1));

  for (let i = m - 1; i >= 0; i -= 1) {
    for (let j = n - 1; j >= 0; j -= 1) {
      if (oldLines[i] === newLines[j]) {
        dp[i][j] = dp[i + 1][j + 1] + 1;
      } else {
        dp[i][j] = dp[i + 1][j] >= dp[i][j + 1] ? dp[i + 1][j] : dp[i][j + 1];
      }
    }
  }

  const raw: CodeChangeLine[] = [];
  let i = 0;
  let j = 0;
  let addedCount = 0;
  let removedCount = 0;
  const modifiedEditorLines = new Set<number>();
  const removedEditorLines = new Set<number>();

  while (i < m && j < n) {
    if (oldLines[i] === newLines[j]) {
      raw.push({ kind: 'context', text: oldLines[i], oldLine: i + editorLineOffset, newLine: j + editorLineOffset });
      i += 1;
      j += 1;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      removedCount += 1;
      removedEditorLines.add(i + editorLineOffset);
      raw.push({ kind: 'removed', text: oldLines[i], oldLine: i + editorLineOffset });
      i += 1;
    } else {
      addedCount += 1;
      modifiedEditorLines.add(Math.min(m, i + 1) - 1 + editorLineOffset);
      raw.push({ kind: 'added', text: newLines[j], newLine: j + editorLineOffset });
      j += 1;
    }
  }
  while (i < m) {
    removedCount += 1;
    removedEditorLines.add(i + editorLineOffset);
    raw.push({ kind: 'removed', text: oldLines[i], oldLine: i + editorLineOffset });
    i += 1;
  }
  while (j < n) {
    addedCount += 1;
    modifiedEditorLines.add(Math.max(1, m) - 1 + editorLineOffset);
    raw.push({ kind: 'added', text: newLines[j], newLine: j + editorLineOffset });
    j += 1;
  }

  // Filter context lines to show compact hunks (2 lines around each change)
  const changedIndices = new Set<number>();
  raw.forEach((row, idx) => {
    if (row.kind !== 'context') {
      for (let k = Math.max(0, idx - 2); k <= Math.min(raw.length - 1, idx + 2); k += 1) {
        changedIndices.add(k);
      }
    }
  });

  const compact = raw.filter((_, idx) => changedIndices.has(idx));
  return {
    addedCount,
    removedCount,
    modifiedEditorLines: Array.from(modifiedEditorLines).sort((a, b) => a - b),
    removedEditorLines: Array.from(removedEditorLines).sort((a, b) => a - b),
    lines: compact.slice(0, 140),
  };
}
