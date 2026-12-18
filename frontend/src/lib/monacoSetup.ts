/**
 * Monaco Editor local bundling setup.
 *
 * Uses the npm-packaged monaco-editor (bundled by Vite) instead of the
 * default CDN loader, so the workspace works fully offline. Language
 * web workers are wired via Vite's `?worker` imports.
 */
import * as monaco from 'monaco-editor';
import { loader } from '@monaco-editor/react';
import editorWorker from 'monaco-editor/esm/vs/editor/editor.worker?worker';
import jsonWorker from 'monaco-editor/esm/vs/language/json/json.worker?worker';
import cssWorker from 'monaco-editor/esm/vs/language/css/css.worker?worker';
import htmlWorker from 'monaco-editor/esm/vs/language/html/html.worker?worker';
import tsWorker from 'monaco-editor/esm/vs/language/typescript/ts.worker?worker';

let configured = false;

export function setupMonaco(): void {
  if (configured) return;
  configured = true;

  self.MonacoEnvironment = {
    getWorker(_workerId: string, label: string): Worker {
      switch (label) {
        case 'json':
          return new jsonWorker();
        case 'css':
        case 'scss':
        case 'less':
          return new cssWorker();
        case 'html':
        case 'handlebars':
        case 'razor':
          return new htmlWorker();
        case 'typescript':
        case 'javascript':
          return new tsWorker();
        default:
          return new editorWorker();
      }
    },
  };

  // Route @monaco-editor/react to the locally bundled instance.
  loader.config({ monaco });
}

/** Map backend language tags to Monaco language ids. */
export function monacoLanguage(language: string): string {
  const known = [
    'python',
    'javascript',
    'typescript',
    'json',
    'html',
    'css',
    'scss',
    'less',
    'markdown',
    'sql',
    'shell',
    'bash',
    'yaml',
    'xml',
    'java',
    'go',
    'rust',
    'c',
    'cpp',
  ];
  const normalized = language.trim().toLowerCase();
  if (normalized === 'bash') return 'shell';
  return known.includes(normalized) ? normalized : 'plaintext';
}

const EXTENSION_LANGUAGE: Record<string, string> = {
  py: 'python',
  js: 'javascript',
  jsx: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  ts: 'typescript',
  tsx: 'typescript',
  json: 'json',
  jsonc: 'json',
  html: 'html',
  htm: 'html',
  vue: 'html',
  css: 'css',
  scss: 'scss',
  sass: 'scss',
  less: 'less',
  md: 'markdown',
  markdown: 'markdown',
  sql: 'sql',
  sh: 'shell',
  bash: 'shell',
  zsh: 'shell',
  ps1: 'shell',
  bat: 'shell',
  yaml: 'yaml',
  yml: 'yaml',
  toml: 'yaml',
  ini: 'yaml',
  xml: 'xml',
  java: 'java',
  go: 'go',
  rs: 'rust',
  c: 'c',
  h: 'c',
  cpp: 'cpp',
  cc: 'cpp',
  hpp: 'cpp',
  cs: 'cpp',
  php: 'cpp',
  txt: 'text',
  csv: 'text',
  env: 'text',
  dockerfile: 'text',
};

/** Infer the backend language tag from a file extension (folder imports). */
export function extensionLanguage(filename: string): string {
  const lower = filename.toLowerCase();
  if (lower === 'dockerfile' || lower === 'makefile') return 'text';
  const dot = lower.lastIndexOf('.');
  if (dot <= 0) return 'text';
  const ext = lower.slice(dot + 1);
  return EXTENSION_LANGUAGE[ext] ?? 'text';
}

/** Textual extensions accepted when importing a whole folder. */
export const IMPORTABLE_EXTENSIONS = new Set(Object.keys(EXTENSION_LANGUAGE));
