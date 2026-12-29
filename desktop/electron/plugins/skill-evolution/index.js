'use strict';

/**
 * Built-in Official Plugin: argus-skill-evolution
 * Full port of @harleendance/dsh-skill-evolution with Bayesian scoring (alpha/beta/confidence),
 * event collection, refine/publish separation, real SKILL.md publishing with rollback chain,
 * 9 registered agent tools, REST API, and interactive dashboard panel at /skill-evolution.
 */

const fs = require('fs');
const fsp = require('fs/promises');
const os = require('os');
const path = require('path');

const STAGES = ['idea', 'draft', 'validated', 'published', 'deprecated'];
const TOKEN_RE = /[\p{L}\p{N}_+#./-]+/gu;

function nowId(prefix) {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

function normalize(value) {
  return String(value || '').toLowerCase().replace(/\s+/g, ' ').trim();
}

function tokenize(value) {
  return new Set((normalize(value).match(TOKEN_RE) || []).filter((t) => t.length > 1));
}

function uniqueStrings(arr) {
  if (!Array.isArray(arr)) return [];
  return [...new Set(arr.map((v) => String(v || '').trim()).filter(Boolean))];
}

function clampScore(value) {
  if (!Number.isFinite(value)) return 60;
  return Math.max(0, Math.min(100, Math.round(value)));
}

function posterior(alpha, beta) {
  const total = Math.max(0, alpha + beta);
  const mean = total === 0 ? 0.5 : alpha / total;
  const confidence = Math.max(0, Math.min(1, total / (total + 8)));
  return {
    score: clampScore(mean * 100),
    confidence: Number(confidence.toFixed(3)),
  };
}

function slugify(name) {
  const cleaned = String(name || 'skill')
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fa5_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
  return cleaned || `skill-${Date.now().toString(36)}`;
}

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  }[ch] || ch));
}

class SkillEvolutionEngine {
  constructor(options = {}) {
    const defaultMem = path.join(os.homedir(), '.argus', 'skill-evolution', 'memory.json');
    const defaultSkillsDir = path.join(os.homedir(), '.argus', 'skills');
    this.storagePath = path.resolve(options.storagePath || defaultMem);
    this.skillDirectory = path.resolve(options.skillDirectory || defaultSkillsDir);
    this.maxSkills = Math.max(10, Math.min(2000, Number(options.maxSkills) || 200));
    this.minSamples = Math.max(1, Math.min(100, Number(options.minSamples) || 3));
  }

  _normalizeSkill(raw) {
    const alpha = Number.isFinite(raw.alpha) ? Math.max(0.5, Number(raw.alpha)) : 3;
    const beta = Number.isFinite(raw.beta) ? Math.max(0.5, Number(raw.beta)) : 2;
    const post = posterior(alpha, beta);
    return {
      id: String(raw.id || nowId('sk')),
      name: String(raw.name || 'Unnamed Skill').trim(),
      purpose: String(raw.purpose || '').trim(),
      triggers: uniqueStrings(raw.triggers),
      inputs: uniqueStrings(raw.inputs),
      outputs: uniqueStrings(raw.outputs),
      stage: STAGES.includes(raw.stage) ? raw.stage : 'draft',
      alpha: Number(alpha.toFixed(2)),
      beta: Number(beta.toFixed(2)),
      score: post.score,
      confidence: post.confidence,
      minSamples: Math.max(1, Number(raw.minSamples) || this.minSamples),
      uses: Math.max(0, Number(raw.uses) || 0),
      wins: Math.max(0, Number(raw.wins) || 0),
      losses: Math.max(0, Number(raw.losses) || 0),
      notes: uniqueStrings(raw.notes).slice(-20),
      createdAt: Number(raw.createdAt) || Date.now(),
      updatedAt: Number(raw.updatedAt) || Date.now(),
    };
  }

  async load() {
    try {
      const raw = await fsp.readFile(this.storagePath, 'utf8');
      const parsed = JSON.parse(raw);
      return {
        version: 2,
        skills: Array.isArray(parsed.skills) ? parsed.skills.map((s) => this._normalizeSkill(s)) : [],
        feedback: Array.isArray(parsed.feedback) ? parsed.feedback.slice(-500) : [],
        events: Array.isArray(parsed.events) ? parsed.events.slice(-500) : [],
        refinements: Array.isArray(parsed.refinements) ? parsed.refinements.slice(-200) : [],
      };
    } catch {
      return { version: 2, skills: [], feedback: [], events: [], refinements: [] };
    }
  }

  async save(memory) {
    await fsp.mkdir(path.dirname(this.storagePath), { recursive: true });
    const tmp = `${this.storagePath}.${process.pid}.${Date.now()}.tmp`;
    await fsp.writeFile(tmp, `${JSON.stringify(memory, null, 2)}\n`, 'utf8');
    await fsp.rename(tmp, this.storagePath);
  }

  async upsert(input = {}) {
    const name = String(input.name || '').trim();
    if (!name) throw new Error('Skill 名称不能为空');
    const memory = await this.load();
    const existingIdx = memory.skills.findIndex(
      (s) => (input.id && s.id === input.id) || normalize(s.name) === normalize(name),
    );
    const now = Date.now();
    let record;
    if (existingIdx >= 0) {
      const prev = memory.skills[existingIdx];
      record = this._normalizeSkill({
        ...prev,
        name,
        purpose: input.purpose !== undefined ? String(input.purpose) : prev.purpose,
        triggers: input.triggers !== undefined ? uniqueStrings([...prev.triggers, ...input.triggers]) : prev.triggers,
        inputs: input.inputs !== undefined ? uniqueStrings(input.inputs) : prev.inputs,
        outputs: input.outputs !== undefined ? uniqueStrings(input.outputs) : prev.outputs,
        stage: input.stage || prev.stage,
        notes: input.note ? [...prev.notes, String(input.note)] : prev.notes,
        updatedAt: now,
      });
      memory.skills[existingIdx] = record;
    } else {
      if (memory.skills.length >= this.maxSkills) {
        throw new Error(`已达到 Skill 上限 (${this.maxSkills})`);
      }
      record = this._normalizeSkill({
        id: input.id || nowId('sk'),
        name,
        purpose: input.purpose || '',
        triggers: input.triggers || [],
        inputs: input.inputs || [],
        outputs: input.outputs || [],
        stage: input.stage || 'draft',
        alpha: 3,
        beta: 2,
        notes: input.note ? [String(input.note)] : [],
        createdAt: now,
        updatedAt: now,
      });
      memory.skills.push(record);
    }
    await this.save(memory);
    return record;
  }

  async search(query, limit = 8) {
    const memory = await this.load();
    const qTokens = tokenize(query);
    if (qTokens.size === 0) {
      return memory.skills
        .slice()
        .sort((a, b) => b.score - a.score)
        .slice(0, limit)
        .map((s) => ({ ...s, matchScore: Number((s.score / 100).toFixed(3)) }));
    }
    const hits = [];
    for (const skill of memory.skills) {
      const hay = tokenize([skill.name, skill.purpose, ...skill.triggers, ...skill.inputs, ...skill.outputs, ...skill.notes].join(' '));
      let overlap = 0;
      for (const tok of qTokens) {
        if (hay.has(tok)) overlap += 1;
      }
      if (overlap === 0 && !normalize(skill.name).includes(normalize(query))) continue;
      const quality = 0.6 + skill.score / 100;
      const proof = 1 + Math.min(0.35, skill.uses * 0.02 + skill.wins * 0.04 - skill.losses * 0.03);
      const base = overlap > 0 ? overlap / Math.sqrt(qTokens.size * Math.max(1, hay.size)) : 0.4;
      hits.push({ ...skill, matchScore: Number((base * quality * proof).toFixed(4)) });
    }
    hits.sort((a, b) => b.matchScore - a.matchScore);
    return hits.slice(0, Math.max(1, Math.min(50, limit)));
  }

  async feedback(input = {}) {
    const memory = await this.load();
    const skill = memory.skills.find(
      (s) => s.id === input.skillId || normalize(s.name) === normalize(input.skillName || input.skillId),
    );
    if (!skill) throw new Error(`未找到目标 Skill：${input.skillId || input.skillName || ''}`);

    const kind = ['success', 'failure', 'improvement', 'risk'].includes(input.kind) ? input.kind : 'improvement';
    const signal = String(input.signal || '').trim();
    const lesson = String(input.lesson || '').trim();
    const beforeScore = skill.score;

    skill.uses += 1;
    if (kind === 'success') {
      skill.wins += 1;
      skill.alpha = Number((skill.alpha + 1.5).toFixed(2));
    } else if (kind === 'failure') {
      skill.losses += 1;
      skill.beta = Number((skill.beta + 1.8).toFixed(2));
    } else if (kind === 'risk') {
      skill.losses += 1;
      skill.beta = Number((skill.beta + 2.2).toFixed(2));
    } else {
      skill.alpha = Number((skill.alpha + 0.5).toFixed(2));
      skill.beta = Number((skill.beta + 0.5).toFixed(2));
    }

    const post = posterior(skill.alpha, skill.beta);
    skill.score = post.score;
    skill.confidence = post.confidence;
    if (lesson) skill.notes = uniqueStrings([...skill.notes, `[${kind}] ${lesson}`]).slice(-20);
    if (skill.uses >= skill.minSamples && skill.score >= 70 && skill.stage === 'draft') {
      skill.stage = 'validated';
    }
    skill.updatedAt = Date.now();

    const record = {
      id: nowId('fb'),
      skillId: skill.id,
      kind,
      signal,
      lesson,
      scoreDelta: skill.score - beforeScore,
      createdAt: Date.now(),
    };
    memory.feedback.push(record);
    if (memory.feedback.length > 500) memory.feedback = memory.feedback.slice(-500);
    await this.save(memory);
    return { skill, feedback: record };
  }

  async collectEvent(input = {}) {
    const memory = await this.load();
    const rec = {
      id: nowId('ev'),
      source: String(input.source || 'agent').trim(),
      eventType: String(input.eventType || 'observation').trim(),
      summary: String(input.summary || '').trim(),
      skillId: input.skillId ? String(input.skillId) : undefined,
      createdAt: Date.now(),
    };
    if (!rec.summary) throw new Error('事件摘要 summary 不能为空');
    memory.events.push(rec);
    if (memory.events.length > 500) memory.events = memory.events.slice(-500);
    await this.save(memory);
    return rec;
  }

  async evolve(skillIdOrName) {
    const memory = await this.load();
    const skill = memory.skills.find(
      (s) => s.id === skillIdOrName || normalize(s.name) === normalize(skillIdOrName),
    );
    if (!skill) throw new Error(`未找到 Skill：${skillIdOrName}`);
    const fb = memory.feedback.filter((f) => f.skillId === skill.id).slice(-10);
    const failures = fb.filter((f) => f.kind === 'failure' || f.kind === 'risk');
    const priority = skill.score < 55 || failures.length >= 2 ? 'high' : skill.uses < skill.minSamples ? 'medium' : 'low';
    const diagnosis = [
      `贝叶斯后验分 ${skill.score}/100（alpha=${skill.alpha}, beta=${skill.beta}, 置信度 ${Math.round(skill.confidence * 100)}%）`,
      `样本数 ${skill.uses}/${skill.minSamples}（胜 ${skill.wins} / 负 ${skill.losses}）`,
      ...(failures.length > 0 ? [`近期存在 ${failures.length} 条失败/风险反馈，需先加固边界约束`] : ['近期无高危失败记录']),
    ];
    const nextVersion = [
      skill.triggers.length < 3 ? '补充至少 3 组精准触发词与反例边界' : '复核触发词覆盖率与误触发率',
      ...(failures.map((f) => `针对「${f.signal || f.lesson}」增加前置验门规则`)),
      '在隔离测试样例上完成一次对照验收后再发布新版 SKILL.md',
    ];
    return {
      skill,
      priority,
      diagnosis,
      nextVersion,
      tests: ['正例触发测试', '反例不误触发测试', '失败回退与报错清晰度验证'],
      risks: failures.map((f) => f.lesson || f.signal).filter(Boolean),
    };
  }

  async refine(skillIdOrName, customNotes = '') {
    const memory = await this.load();
    const skill = memory.skills.find(
      (s) => s.id === skillIdOrName || normalize(s.name) === normalize(skillIdOrName),
    );
    if (!skill) throw new Error(`未找到 Skill：${skillIdOrName}`);

    const fb = memory.feedback.filter((f) => f.skillId === skill.id).slice(-8);
    const proposalLines = [
      '---',
      `name: ${slugify(skill.name)}`,
      `description: ${skill.purpose || skill.name}`,
      '---',
      '',
      `# ${skill.name}`,
      '',
      `> 自动提炼自 Argus 自进化 Skill 中心（当前评分 ${skill.score}/100 · 置信度 ${Math.round(skill.confidence * 100)}% · 样本 ${skill.uses}）`,
      '',
      '## 适用场景与触发词',
      ...(skill.triggers.length > 0 ? skill.triggers.map((t) => `- ${t}`) : ['- 根据任务上下文按需启用']),
      '',
      '## 输入与预期输出',
      `- **输入**：${skill.inputs.join('、') || '任务上下文与目标文件'}`,
      `- **输出**：${skill.outputs.join('、') || '可验证结果与风险说明'}`,
      '',
      '## 沉淀经验与风险红线',
      ...(skill.notes.length > 0 ? skill.notes.map((n) => `- ${n}`) : ['- 执行前先确认输入完整性与边界条件']),
      ...(fb.filter((f) => f.lesson).map((f) => `- [${f.kind}] ${f.lesson}`)),
      ...(customNotes ? ['', '## 补充说明', customNotes] : []),
      '',
    ];

    const refinement = {
      id: nowId('ref'),
      skillId: skill.id,
      status: 'proposed',
      proposal: proposalLines.join('\n'),
      rationale: [
        `汇总 ${skill.uses} 次使用与 ${fb.length} 条近期反馈`,
        '提炼阶段仅生成草案，不会修改磁盘 SKILL.md，确认后再执行 publish',
      ],
      createdAt: Date.now(),
    };
    memory.refinements.push(refinement);
    if (memory.refinements.length > 200) memory.refinements = memory.refinements.slice(-200);
    await this.save(memory);
    return refinement;
  }

  async publish(refinementId) {
    const memory = await this.load();
    const ref = memory.refinements.find((r) => r.id === refinementId);
    if (!ref) throw new Error(`未找到提炼草案：${refinementId}`);
    const skill = memory.skills.find((s) => s.id === ref.skillId);
    if (!skill) throw new Error('关联 Skill 不存在');

    const slug = slugify(skill.name);
    const skillDir = path.join(this.skillDirectory, slug);
    const targetFile = path.join(skillDir, 'SKILL.md');
    const rollbackDir = path.join(skillDir, '.rollback');
    await fsp.mkdir(skillDir, { recursive: true });

    let backupFile = null;
    if (fs.existsSync(targetFile)) {
      await fsp.mkdir(rollbackDir, { recursive: true });
      backupFile = path.join(rollbackDir, `SKILL.${Date.now()}.md`);
      await fsp.copyFile(targetFile, backupFile);
    }

    const tmp = `${targetFile}.${Date.now()}.tmp`;
    await fsp.writeFile(tmp, ref.proposal, 'utf8');
    await fsp.rename(tmp, targetFile);

    ref.status = 'applied';
    ref.appliedAt = Date.now();
    skill.stage = 'published';
    skill.updatedAt = Date.now();
    await this.save(memory);

    return {
      ok: true,
      skillId: skill.id,
      slug,
      targetFile,
      backupFile,
    };
  }

  async rollback(skillIdOrName) {
    const memory = await this.load();
    const skill = memory.skills.find(
      (s) => s.id === skillIdOrName || normalize(s.name) === normalize(skillIdOrName),
    );
    const slug = skill ? slugify(skill.name) : slugify(skillIdOrName);
    const skillDir = path.join(this.skillDirectory, slug);
    const targetFile = path.join(skillDir, 'SKILL.md');
    const rollbackDir = path.join(skillDir, '.rollback');

    if (!fs.existsSync(rollbackDir)) {
      throw new Error(`未找到 ${slug} 的回退备份链`);
    }
    const backups = (await fsp.readdir(rollbackDir))
      .filter((f) => f.startsWith('SKILL.') && f.endsWith('.md'))
      .sort()
      .reverse();
    if (backups.length === 0) {
      throw new Error(`回退目录为空：${rollbackDir}`);
    }
    const latest = path.join(rollbackDir, backups[0]);
    const restoredContent = await fsp.readFile(latest, 'utf8');
    const tmp = `${targetFile}.${Date.now()}.tmp`;
    await fsp.writeFile(tmp, restoredContent, 'utf8');
    await fsp.rename(tmp, targetFile);
    await fsp.unlink(latest).catch(() => {});

    return {
      ok: true,
      slug,
      targetFile,
      restoredFrom: backups[0],
      remainingBackups: backups.length - 1,
    };
  }

  async snapshot() {
    const memory = await this.load();
    const stageCounts = { idea: 0, draft: 0, validated: 0, published: 0, deprecated: 0 };
    for (const s of memory.skills) {
      stageCounts[s.stage] = (stageCounts[s.stage] || 0) + 1;
    }
    const avg =
      memory.skills.length === 0
        ? 0
        : Math.round(memory.skills.reduce((acc, s) => acc + s.score, 0) / memory.skills.length);
    const sorted = memory.skills.slice().sort((a, b) => b.score - a.score);
    const topSkills = sorted.slice(0, 6);
    const weakSkills = sorted.filter((s) => s.score < 60 || s.losses > 0).slice(-6).reverse();
    const recommendations = [];
    if (memory.skills.length === 0) {
      recommendations.push('先注册 1-2 个高频工程 Skill（如代码审查清单、PR 自检清单），让系统开始积累贝叶斯证据。');
    } else {
      const lowSamples = memory.skills.filter((s) => s.uses < s.minSamples).length;
      if (lowSamples > 0) recommendations.push(`有 ${lowSamples} 个 Skill 样本数不足 ${this.minSamples}，建议持续记录实测成功/失败反馈。`);
      if (weakSkills.length > 0) recommendations.push(`优先对弱项「${weakSkills[0].name}」执行提炼（refine）并补齐失败教训。`);
      if (stageCounts.published === 0) recommendations.push('尚未发布真实 SKILL.md，可对高分 Skill 执行 refine → publish。');
    }

    return {
      generatedAt: Date.now(),
      memoryPath: this.storagePath,
      skillDirectory: this.skillDirectory,
      totalSkills: memory.skills.length,
      totalFeedback: memory.feedback.length,
      totalEvents: memory.events.length,
      averageScore: avg,
      stageCounts,
      topSkills,
      weakSkills,
      skills: sorted,
      recentFeedback: memory.feedback.slice(-12).reverse(),
      recentEvents: memory.events.slice(-12).reverse(),
      refinements: memory.refinements.slice(-12).reverse(),
      recommendations,
    };
  }
}

function readJsonBody(req) {
  return new Promise((resolve) => {
    let raw = '';
    req.on('data', (chunk) => {
      if (raw.length < 1024 * 1024) raw += String(chunk);
    });
    req.on('end', () => {
      try {
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        resolve({});
      }
    });
    req.on('error', () => resolve({}));
  });
}

function sendJson(res, status, data) {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  res.end(JSON.stringify(data));
}

function renderPanelHtml(snapshot) {
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>Argus 自进化 Skill 中心</title>
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body { background: #0c0d12; color: #e4e4e7; font-family: "Segoe UI", "Microsoft YaHei", system-ui, sans-serif; padding: 22px; line-height: 1.5; }
    .wrap { max-width: 1080px; margin: 0 auto; }
    header { display: flex; justify-content: space-between; align-items: flex-end; gap: 16px; border-bottom: 1px solid #27272a; padding-bottom: 14px; margin-bottom: 18px; }
    h1 { font-size: 20px; font-weight: 700; color: #fafafa; }
    .meta { font-size: 12px; color: #a1a1aa; margin-top: 4px; word-break: break-all; }
    .score { font-size: 36px; font-weight: 800; color: #34d399; white-space: nowrap; }
    .score small { font-size: 14px; color: #71717a; font-weight: 500; }
    .grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 14px; }
    @media (max-width: 780px) { .grid { grid-template-columns: 1fr; } }
    .card { background: #14151c; border: 1px solid #27272a; border-radius: 12px; padding: 14px; }
    .card h2 { font-size: 13px; font-weight: 600; color: #d4d4d8; margin-bottom: 10px; display: flex; justify-content: space-between; align-items: center; }
    .row { display: flex; gap: 8px; flex-wrap: wrap; margin-bottom: 8px; }
    input, textarea, select { width: 100%; background: #09090b; border: 1px solid #3f3f46; color: #fafafa; border-radius: 8px; padding: 7px 10px; font-size: 12px; outline: none; }
    input:focus, textarea:focus { border-color: #6366f1; }
    button { background: #27272a; color: #e4e4e7; border: 1px solid #3f3f46; border-radius: 7px; padding: 6px 11px; font-size: 12px; cursor: pointer; }
    button:hover { background: #3f3f46; }
    button.primary { background: #4f46e5; border-color: #4f46e5; color: #fff; }
    button.primary:hover { background: #4338ca; }
    button.ok { background: #059669; border-color: #059669; color: #fff; }
    button.danger { background: #be123c; border-color: #be123c; color: #fff; }
    .skill-item { background: #18181b; border: 1px solid #27272a; border-radius: 9px; padding: 10px; margin-bottom: 8px; }
    .skill-head { display: flex; justify-content: space-between; align-items: center; gap: 8px; }
    .badge { font-size: 10px; padding: 2px 7px; border-radius: 999px; background: #27272a; color: #a1a1aa; }
    .badge.green { background: rgba(16,185,129,.15); color: #6ee7b7; }
    .sub { font-size: 11px; color: #a1a1aa; margin-top: 4px; }
    .actions { display: flex; gap: 6px; flex-wrap: wrap; margin-top: 8px; }
    pre { background: #09090b; border: 1px solid #27272a; border-radius: 8px; padding: 10px; font-size: 11px; color: #cbd5e1; white-space: pre-wrap; max-height: 220px; overflow: auto; margin-top: 8px; }
    .msg { padding: 8px 12px; border-radius: 8px; font-size: 12px; margin-bottom: 12px; background: rgba(99,102,241,.16); border: 1px solid rgba(99,102,241,.35); color: #c7d2fe; display: none; }
    .msg.show { display: block; }
  </style>
</head>
<body>
  <div class="wrap">
    <header>
      <div>
        <h1>自进化 Skill 中心（贝叶斯评分 · SKILL.md 发布与回滚链）</h1>
        <div class="meta">记忆文件：${escapeHtml(snapshot.memoryPath)} ｜ 发布目录：${escapeHtml(snapshot.skillDirectory)}</div>
      </div>
      <div class="score" id="avgScore">${snapshot.averageScore}<small>/100</small></div>
    </header>
    <div class="msg" id="msg"></div>
    <div class="grid">
      <div class="card">
        <h2>注册 / 更新 Skill</h2>
        <div class="row"><input id="skName" placeholder="Skill 名称（如：DSH 插件架构评审）" /></div>
        <div class="row"><input id="skPurpose" placeholder="用途说明" /></div>
        <div class="row"><input id="skTriggers" placeholder="触发词（逗号分隔，如：review plugin, cordis, 审查）" /></div>
        <div class="row"><button class="primary" id="btnUpsert">保存到本地记忆</button></div>
      </div>
      <div class="card">
        <h2>系统建议与阶段统计</h2>
        <div id="stageStats" class="sub"></div>
        <ul id="recList" style="margin-top:8px;padding-left:18px;font-size:12px;color:#cbd5e1;"></ul>
      </div>
    </div>
    <div class="card" style="margin-top:14px;">
      <h2><span>全部 Skill 资产（实时贝叶斯后验）</span><button id="btnRefresh">刷新</button></h2>
      <div id="skillList"></div>
    </div>
    <div class="card" style="margin-top:14px;">
      <h2>最近提炼草案（先审后发 → 写入真实 SKILL.md 并自动建回滚备份）</h2>
      <div id="refList"></div>
    </div>
  </div>
  <script>
    const msgEl = document.getElementById('msg');
    function showMsg(text) {
      msgEl.textContent = text;
      msgEl.classList.add('show');
    }
    async function api(url, body) {
      const res = await fetch(url, body ? {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      } : undefined);
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || ('HTTP ' + res.status));
      return data;
    }
    function esc(s) {
      return String(s || '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
    }
    async function refresh() {
      const snap = await api('/api/skill-evolution/snapshot');
      document.getElementById('avgScore').innerHTML = snap.averageScore + '<small>/100</small>';
      document.getElementById('stageStats').textContent =
        '总数 ' + snap.totalSkills + ' ｜ idea:' + snap.stageCounts.idea +
        ' draft:' + snap.stageCounts.draft + ' validated:' + snap.stageCounts.validated +
        ' published:' + snap.stageCounts.published + ' ｜ 反馈:' + snap.totalFeedback + ' ｜ 事件:' + snap.totalEvents;
      document.getElementById('recList').innerHTML = (snap.recommendations || []).map(r => '<li>' + esc(r) + '</li>').join('');
      const listEl = document.getElementById('skillList');
      if (!snap.skills || snap.skills.length === 0) {
        listEl.innerHTML = '<div class="sub">暂无 Skill，可在上方注册首个工程 Skill。</div>';
      } else {
        listEl.innerHTML = snap.skills.map(s => (
          '<div class="skill-item">' +
            '<div class="skill-head"><strong>' + esc(s.name) + '</strong>' +
            '<div><span class="badge green">' + s.score + '/100 · ' + Math.round(s.confidence * 100) + '% 置信</span> ' +
            '<span class="badge">' + esc(s.stage) + '</span></div></div>' +
            '<div class="sub">' + esc(s.purpose || '无说明') + ' ｜ 触发词: ' + esc((s.triggers || []).join(', ')) +
            ' ｜ α=' + s.alpha + ' β=' + s.beta + ' 用=' + s.uses + ' 胜=' + s.wins + ' 负=' + s.losses + '</div>' +
            '<div class="actions">' +
              '<button class="ok" data-action="fb" data-kind="success" data-id="' + esc(s.id) + '">+ 成功反馈</button>' +
              '<button class="danger" data-action="fb" data-kind="failure" data-id="' + esc(s.id) + '">- 失败反馈</button>' +
              '<button class="primary" data-action="refine" data-id="' + esc(s.id) + '">提炼 vNext 草案</button>' +
              '<button data-action="rollback" data-id="' + esc(s.id) + '">回滚 SKILL.md</button>' +
            '</div>' +
          '</div>'
        )).join('');
      }
      const refEl = document.getElementById('refList');
      if (!snap.refinements || snap.refinements.length === 0) {
        refEl.innerHTML = '<div class="sub">暂无草案。点击某个 Skill 的「提炼 vNext 草案」后可在此审查并一键发布到真实目录。</div>';
      } else {
        refEl.innerHTML = snap.refinements.map(r => (
          '<div class="skill-item">' +
            '<div class="skill-head"><strong>草案 ' + esc(r.id) + '</strong><span class="badge">' + esc(r.status) + '</span></div>' +
            '<pre>' + esc(r.proposal) + '</pre>' +
            (r.status === 'proposed' ? '<div class="actions"><button class="primary" data-action="publish" data-id="' + esc(r.id) + '">确认发布到真实 SKILL.md</button></div>' : '') +
          '</div>'
        )).join('');
      }
    }
    document.addEventListener('click', async (ev) => {
      const btn = ev.target && ev.target.closest ? ev.target.closest('button[data-action]') : null;
      if (!btn) return;
      const action = btn.getAttribute('data-action');
      const id = btn.getAttribute('data-id') || '';
      try {
        if (action === 'fb') {
          const kind = btn.getAttribute('data-kind') || 'success';
          await api('/api/skill-evolution/feedback', { skillId: id, kind, signal: 'manual-ui', lesson: kind === 'success' ? '面板验收通过' : '发现需改进边界' });
          showMsg('已记录 ' + kind + ' 反馈并更新贝叶斯评分');
        } else if (action === 'refine') {
          const ref = await api('/api/skill-evolution/refine', { skillId: id });
          showMsg('已生成 vNext 提炼草案 ' + ref.id + '（未写盘，请在下方审查后发布）');
        } else if (action === 'publish') {
          const res = await api('/api/skill-evolution/publish', { refinementId: id });
          showMsg('已发布真实 SKILL.md：' + res.targetFile + (res.backupFile ? '（已建回滚备份）' : ''));
        } else if (action === 'rollback') {
          const res = await api('/api/skill-evolution/rollback', { skillId: id });
          showMsg('已回滚 ' + res.slug + ' 的 SKILL.md（来源：' + res.restoredFrom + '）');
        }
        await refresh();
      } catch (e) { showMsg(e.message); }
    });
    document.getElementById('btnUpsert').addEventListener('click', async () => {
      const name = document.getElementById('skName').value.trim();
      if (!name) return showMsg('请填写 Skill 名称');
      const purpose = document.getElementById('skPurpose').value.trim();
      const triggers = document.getElementById('skTriggers').value.split(/[,，]/).map(s => s.trim()).filter(Boolean);
      try {
        await api('/api/skill-evolution/upsert', { name, purpose, triggers });
        document.getElementById('skName').value = '';
        document.getElementById('skPurpose').value = '';
        document.getElementById('skTriggers').value = '';
        showMsg('已保存 Skill：' + name);
        await refresh();
      } catch (e) { showMsg(e.message); }
    });
    document.getElementById('btnRefresh').addEventListener('click', refresh);
    refresh();
  </script>
</body>
</html>`;
}

const manifest = {
  id: 'argus-skill-evolution',
  name: '自进化 Skill 中心',
  packageName: '@argus/plugin-skill-evolution',
  version: '2.0.0',
  description: 'DSH 同款贝叶斯自进化 Skill 引擎：事件采集、置信度评分、提炼/发布分离、真实 SKILL.md 写入与回滚链。',
  author: 'Argus AI (ported from dsh-skill-evolution)',
  protocol: 'argus-builtin',
  immutable: false,
  sidebar: {
    label: 'Skill 自进化面板',
    title: '自进化 Skill 中心',
    panelPath: '/skill-evolution',
  },
  settingsSchema: [
    { key: 'announceToAgent', label: '向 AI 助手注入系统提示', type: 'boolean', default: true },
    { key: 'maxSkills', label: '最大 Skill 容量', type: 'number', default: 200, min: 10, max: 2000 },
    { key: 'minSamples', label: '晋级最小样本数', type: 'number', default: 3, min: 1, max: 100 },
    { key: 'skillDirectory', label: 'SKILL.md 发布目录（留空使用默认目录）', type: 'string', default: '' },
  ],
};

function apply(ctx, config = {}) {
  const storagePath = config.storagePath || path.join(ctx.profileDataDir, 'skill-evolution-memory.json');
  const engine = new SkillEvolutionEngine({
    storagePath,
    maxSkills: config.maxSkills ?? 200,
    minSamples: config.minSamples ?? 3,
    skillDirectory: config.skillDirectory || undefined,
  });

  // Register 9 Agent Tools (1:1 parity with dsh-skill-evolution)
  const toolDefs = [
    {
      name: 'skill_center_upsert',
      description: '新增或更新一个本地自进化 Skill 资产',
      handler: (args) => engine.upsert(args),
    },
    {
      name: 'skill_center_search',
      description: '按关键词/任务检索可复用 Skill（含贝叶斯质量加权）',
      handler: (args) => engine.search(args?.query || '', args?.limit || 8),
    },
    {
      name: 'skill_center_feedback',
      description: '记录 success/failure/improvement/risk 反馈并更新贝叶斯评分',
      handler: (args) => engine.feedback(args),
    },
    {
      name: 'skill_center_collect_event',
      description: '采集 session/prompt/tool/validation 事件写入 Skill 记忆',
      handler: (args) => engine.collectEvent(args),
    },
    {
      name: 'skill_center_evolve',
      description: '生成指定 Skill 的诊断与下一版进化计划',
      handler: (args) => engine.evolve(args?.skillId || args?.skillName || ''),
    },
    {
      name: 'skill_center_refine',
      description: '生成 vNext SKILL.md 提炼草案（不写盘，提炼与执行分离）',
      handler: (args) => engine.refine(args?.skillId || args?.skillName || '', args?.notes || ''),
    },
    {
      name: 'skill_center_publish',
      description: '将已审草案写入真实 SKILL.md，覆盖前自动建立回滚链',
      handler: (args) => engine.publish(args?.refinementId || ''),
    },
    {
      name: 'skill_center_rollback',
      description: '从回滚链恢复上一版 SKILL.md',
      handler: (args) => engine.rollback(args?.skillId || args?.skillName || ''),
    },
    {
      name: 'skill_center_snapshot',
      description: '导出 Skill 中心完整健康快照',
      handler: () => engine.snapshot(),
    },
  ];
  for (const t of toolDefs) {
    ctx.tools.register(t);
  }

  // Register HTTP Panel + JSON REST routes on Desktop Gateway
  ctx.webServer.register({
    kind: 'exact',
    path: '/skill-evolution',
    handler: async (_req, res) => {
      const snap = await engine.snapshot();
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
      res.end(renderPanelHtml(snap));
    },
  });
  ctx.webServer.register({
    kind: 'exact',
    path: '/api/skill-evolution/snapshot',
    handler: async (_req, res) => sendJson(res, 200, await engine.snapshot()),
  });
  ctx.webServer.register({
    kind: 'exact',
    path: '/api/skill-evolution/upsert',
    handler: async (req, res) => {
      try {
        const body = await readJsonBody(req);
        sendJson(res, 200, await engine.upsert(body));
      } catch (e) {
        sendJson(res, 400, { error: e.message });
      }
    },
  });
  ctx.webServer.register({
    kind: 'exact',
    path: '/api/skill-evolution/feedback',
    handler: async (req, res) => {
      try {
        const body = await readJsonBody(req);
        sendJson(res, 200, await engine.feedback(body));
      } catch (e) {
        sendJson(res, 400, { error: e.message });
      }
    },
  });
  ctx.webServer.register({
    kind: 'exact',
    path: '/api/skill-evolution/refine',
    handler: async (req, res) => {
      try {
        const body = await readJsonBody(req);
        sendJson(res, 200, await engine.refine(body.skillId || body.skillName, body.notes));
      } catch (e) {
        sendJson(res, 400, { error: e.message });
      }
    },
  });
  ctx.webServer.register({
    kind: 'exact',
    path: '/api/skill-evolution/publish',
    handler: async (req, res) => {
      try {
        const body = await readJsonBody(req);
        sendJson(res, 200, await engine.publish(body.refinementId));
      } catch (e) {
        sendJson(res, 400, { error: e.message });
      }
    },
  });
  ctx.webServer.register({
    kind: 'exact',
    path: '/api/skill-evolution/rollback',
    handler: async (req, res) => {
      try {
        const body = await readJsonBody(req);
        sendJson(res, 200, await engine.rollback(body.skillId || body.skillName));
      } catch (e) {
        sendJson(res, 400, { error: e.message });
      }
    },
  });

  // Register System Prompt Guidance
  if (config.announceToAgent !== false) {
    ctx.systemPrompt.section({
      name: 'plugin:argus-skill-evolution',
      order: 115,
      text: '已启用本地自进化 Skill 中心插件（argus-skill-evolution）：包含贝叶斯评分、skill_center_search/upsert/feedback/refine/publish/rollback 等工具，支持提炼草案审查后再发布真实 SKILL.md。',
    });
  }
}

module.exports = {
  manifest,
  apply,
  SkillEvolutionEngine,
};
