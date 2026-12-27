/**
 * Cross-file symbol navigation (Go to Definition F12 & Find References Shift+F12)
 * for both Electron local disk workspaces and Cloud workspaces.
 */

import { getDesktopBridge } from './desktopBridge';

export interface SymbolMatch {
  path: string;
  filename: string;
  language: string;
  line: number;
  column: number;
  preview: string;
  isDefinition: boolean;
}

export async function findWorkspaceSymbol(params: {
  symbol: string;
  mode: 'definition' | 'references';
  isLocalMode: boolean;
  localRootPath?: string;
  cloudFiles: Array<{ path: string; filename: string; language: string; content: string }>;
  maxResults?: number;
}): Promise<{ matches: SymbolMatch[]; truncated: boolean }> {
  const sym = params.symbol.trim();
  const maxResults = params.maxResults ?? 60;
  if (!sym || !/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(sym)) {
    return { matches: [], truncated: false };
  }

  const desktop = getDesktopBridge();
  if (params.isLocalMode && desktop && params.localRootPath) {
    return desktop.fs.findSymbol(params.localRootPath, sym, params.mode, { maxResults });
  }

  const escaped = sym.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const defRegex = new RegExp(
    `(?:^|\\s)(?:export\\s+)?(?:default\\s+)?(?:async\\s+)?(?:def|class|function|interface|type|enum|struct|trait|fn|func\\s+(?:\\([^)]*\\)\\s+)?|record)\\s+${escaped}\\b|(?:^|\\s)(?:export\\s+)?(?:const|let|var)\\s+${escaped}\\s*(?::[^=]+)?=`,
  );
  const refRegex = new RegExp(`\\b${escaped}\\b`);

  const matches: SymbolMatch[] = [];
  let truncated = false;
  for (const f of params.cloudFiles) {
    const content = f.content || '';
    if (!content.includes(sym)) continue;
    const lines = content.split(/\r?\n/);
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      if (!line.includes(sym)) continue;
      const isDef = defRegex.test(line);
      if (params.mode === 'definition' && !isDef) continue;
      const m = refRegex.exec(line);
      if (!m) continue;
      matches.push({
        path: f.path || '',
        filename: f.filename,
        language: f.language,
        line: i + 1,
        column: m.index + 1,
        preview: line.trim().slice(0, 180),
        isDefinition: isDef,
      });
      if (matches.length >= maxResults) {
        truncated = true;
        break;
      }
    }
    if (truncated) break;
  }

  matches.sort((a, b) => Number(b.isDefinition) - Number(a.isDefinition));
  return { matches, truncated };
}
