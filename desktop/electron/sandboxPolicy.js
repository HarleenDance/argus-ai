'use strict';

/**
 * Windows-aware Execution Sandbox & Permission Presets
 * Inspired by DSH Desktop's windows-pwsh-sandbox, windows-agent-presets & dsh-user-approval.
 */

const logger = require('./logger');

const PRESETS = {
  'read-only': {
    id: 'read-only',
    label: '只读模式（最安全）',
    description: '允许浏览目录、读文件、git status/diff/log 及只读命令；禁止写入文件和执行修改类命令。',
    allowWriteFiles: false,
    allowGitWrite: false,
    allowShellExec: true,
    requireApprovalForWriteCmd: true,
  },
  'workspace-write': {
    id: 'workspace-write',
    label: '工作区受限模式（推荐）',
    description: '允许在已授权工作区内读写文件与常规开发命令；高危/破坏性命令弹窗要求人工二次确认。',
    allowWriteFiles: true,
    allowGitWrite: true,
    allowShellExec: true,
    requireApprovalForWriteCmd: false,
  },
  'full-access': {
    id: 'full-access',
    label: '完全访问模式',
    description: '允许工作区内全部操作，仅对极端破坏性命令（磁盘格式化、系统目录删除、强制覆盖远端）弹窗拦截。',
    allowWriteFiles: true,
    allowGitWrite: true,
    allowShellExec: true,
    requireApprovalForWriteCmd: false,
  },
};

const DANGEROUS_COMMAND_RULES = [
  { id: 'rm-rf', level: 'critical', reason: '递归强制删除文件/目录', pattern: /\brm\s+-[^\s]*r[^\s]*f|\brm\s+-rf\b/i },
  { id: 'pwsh-remove-force', level: 'critical', reason: 'PowerShell 强制递归删除', pattern: /\bRemove-Item\b.*(-Recurse|-Force)/i },
  { id: 'cmd-rd-del', level: 'critical', reason: 'Windows 批量递归删除', pattern: /\b(rmdir|rd)\s+\/s|\bdel\s+\/s\s+\/q/i },
  { id: 'disk-format', level: 'critical', reason: '磁盘格式化/分区破坏命令', pattern: /\b(format\s+[a-z]:|diskpart|mkfs\b|dd\s+if=)/i },
  { id: 'pipe-exec', level: 'high', reason: '远程脚本下载并直接执行', pattern: /\b(curl|wget|irm|Invoke-RestMethod|Invoke-WebRequest)\b.*\|\s*(sh|bash|iex|Invoke-Expression|powershell)/i },
  { id: 'git-force-push', level: 'high', reason: 'Git 强制推送或硬重置历史', pattern: /\bgit\s+(push\s+.*(-f|--force)|reset\s+--hard|clean\s+-[^\s]*f)/i },
  { id: 'shutdown', level: 'high', reason: '关机/重启系统命令', pattern: /\b(shutdown|Stop-Computer|Restart-Computer)\b/i },
  { id: 'reg-modify', level: 'high', reason: '修改 Windows 注册表/系统策略', pattern: /\b(reg\s+(add|delete)|Set-ExecutionPolicy|icacls\s+C:\\Windows)/i },
];

const READONLY_SAFE_CMD_RE =
  /^(echo|dir|ls|pwd|cd|cat|type|head|tail|git\s+(status|diff|log|branch|show|rev-parse)|python\s+--version|node\s+-v|npm\s+-v|pytest\s+--collect-only|where|which|Get-ChildItem|Get-Content|Get-Location)\b/i;

const MAX_AUDIT = 60;

class SandboxPolicy {
  constructor({ config, approveHandler }) {
    this.config = config;
    this.approveHandler = typeof approveHandler === 'function' ? approveHandler : null;
    this.auditLog = [];
  }

  getPresetId() {
    const raw = this.config?.get()?.sandboxPreset;
    return PRESETS[raw] ? raw : 'workspace-write';
  }

  getState() {
    const presetId = this.getPresetId();
    const cfg = this.config?.get() || {};
    return {
      presetId,
      preset: PRESETS[presetId],
      presets: Object.values(PRESETS),
      requireCommandApproval: cfg.requireCommandApproval !== false,
      preferredShell: process.platform === 'win32' ? 'powershell' : 'sh',
      auditLog: this.auditLog.slice(-30).reverse(),
    };
  }

  setPolicy({ presetId, requireCommandApproval }) {
    const patch = {};
    if (presetId !== undefined) {
      if (!PRESETS[presetId]) throw new Error(`未知沙箱预设：${String(presetId)}`);
      patch.sandboxPreset = presetId;
    }
    if (requireCommandApproval !== undefined) {
      patch.requireCommandApproval = Boolean(requireCommandApproval);
    }
    this.config.update(patch);
    logger.info('sandbox', 'Updated sandbox policy', patch);
    return this.getState();
  }

  _recordAudit(entry) {
    this.auditLog.push({
      ts: new Date().toISOString(),
      ...entry,
    });
    if (this.auditLog.length > MAX_AUDIT) {
      this.auditLog.shift();
    }
  }

  assertCanWriteFile(targetPath) {
    const preset = PRESETS[this.getPresetId()];
    if (!preset.allowWriteFiles) {
      this._recordAudit({ action: 'write-file', target: targetPath, decision: 'blocked', reason: '当前处于只读沙箱模式' });
      throw new Error('当前处于「只读模式」沙箱，禁止写入本地文件。请在桌面插件中心切换为「工作区受限模式」。');
    }
  }

  assertCanGitWrite(action, cwd) {
    const preset = PRESETS[this.getPresetId()];
    const mutating = new Set([
      'commit',
      'stage',
      'stage_file',
      'unstage_file',
      'discard_file',
      'checkout',
      'merge',
      'merge_abort',
      'merge_continue',
      'pull',
      'pull_merge',
      'push',
    ]);
    if (!preset.allowGitWrite && mutating.has(action)) {
      this._recordAudit({ action: `git:${action}`, target: cwd, decision: 'blocked', reason: '当前处于只读沙箱模式' });
      throw new Error(`当前处于「只读模式」沙箱，禁止执行 git ${action}。`);
    }
  }

  inspectCommand(command) {
    const trimmed = String(command || '').trim();
    const matched = [];
    for (const rule of DANGEROUS_COMMAND_RULES) {
      if (rule.pattern.test(trimmed)) {
        matched.push({ id: rule.id, level: rule.level, reason: rule.reason });
      }
    }
    return matched;
  }

  async assertCanRunCommand(command, cwd) {
    const presetId = this.getPresetId();
    const trimmed = String(command || '').trim();
    const findings = this.inspectCommand(trimmed);
    const approvalOn = this.config?.get()?.requireCommandApproval !== false;

    if (presetId === 'read-only' && !READONLY_SAFE_CMD_RE.test(trimmed)) {
      this._recordAudit({ action: 'exec', command: trimmed, cwd, decision: 'blocked', reason: '只读模式仅允许白名单只读命令' });
      throw new Error(`只读沙箱已拦截非只读命令：${trimmed}。如需执行请切换至「工作区受限模式」。`);
    }

    const needsApproval =
      findings.length > 0 &&
      (presetId !== 'full-access' || findings.some((f) => f.level === 'critical')) &&
      approvalOn;

    if (needsApproval) {
      const reasons = findings.map((f) => f.reason).join('；');
      if (!this.approveHandler) {
        this._recordAudit({ action: 'exec', command: trimmed, cwd, decision: 'blocked', reason: reasons });
        throw new Error(`高危命令已被沙箱拦截（${reasons}）：${trimmed}`);
      }
      const approved = await this.approveHandler({ command: trimmed, cwd, findings, reasons });
      this._recordAudit({
        action: 'exec',
        command: trimmed,
        cwd,
        decision: approved ? 'approved-by-user' : 'denied-by-user',
        reason: reasons,
      });
      if (!approved) {
        throw new Error(`用户拒绝执行高危命令（${reasons}）`);
      }
      return;
    }

    this._recordAudit({ action: 'exec', command: trimmed, cwd, decision: 'allowed', reason: presetId });
  }
}

module.exports = {
  SandboxPolicy,
  PRESETS,
  DANGEROUS_COMMAND_RULES,
};
