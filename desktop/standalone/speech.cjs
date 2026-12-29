'use strict';

const { spawn } = require('node:child_process');
const readline = require('node:readline');

const SPEECH_PS_TEMPLATE = String.raw`
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$ErrorActionPreference = 'Stop'
$code = @'
using System;
using System.Linq;
using System.Speech.Recognition;

public static class ArgusSpeechRunner {
    private static string Esc(string s) {
        if (s == null) return "";
        return s.Replace("\\", "\\\\").Replace("\"", "\\\"").Replace("\r", " ").Replace("\n", " ");
    }
    private static void Emit(string type, string key, string val) {
        Console.WriteLine("{\"type\":\"" + type + "\",\"" + key + "\":\"" + Esc(val) + "\"}");
        Console.Out.Flush();
    }
    public static int Run(string preferLang) {
        try {
            var recs = SpeechRecognitionEngine.InstalledRecognizers();
            if (recs == null || recs.Count == 0) {
                Emit("error", "message", "未检测到 Windows 离线语音识别引擎，请在「系统设置 → 时间和语言 → 语音」中安装中文语音包。");
                return 1;
            }
            RecognizerInfo chosen = null;
            if (!string.IsNullOrEmpty(preferLang)) {
                chosen = recs.FirstOrDefault(r => r.Culture.Name.StartsWith(preferLang, StringComparison.OrdinalIgnoreCase));
            }
            if (chosen == null) {
                chosen = recs.FirstOrDefault(r => r.Culture.Name.StartsWith("zh", StringComparison.OrdinalIgnoreCase)) ?? recs[0];
            }
            using (var engine = new SpeechRecognitionEngine(chosen)) {
                engine.LoadGrammar(new DictationGrammar());
                engine.SetInputToDefaultAudioDevice();
                engine.SpeechHypothesized += (s, e) => {
                    if (e.Result != null && !string.IsNullOrWhiteSpace(e.Result.Text)) {
                        Emit("interim", "text", e.Result.Text);
                    }
                };
                engine.SpeechRecognized += (s, e) => {
                    if (e.Result != null && !string.IsNullOrWhiteSpace(e.Result.Text)) {
                        Emit("final", "text", e.Result.Text);
                    }
                };
                engine.RecognizeAsync(RecognizeMode.Multiple);
                Emit("ready", "recognizer", chosen.Id + " (" + chosen.Culture.Name + ")");
                Console.In.ReadLine();
                engine.RecognizeAsyncCancel();
            }
            Emit("end", "reason", "stopped");
            return 0;
        } catch (Exception ex) {
            Emit("error", "message", "无法打开系统麦克风或语音引擎：" + ex.Message);
            return 2;
        }
    }
}
'@
Add-Type -TypeDefinition $code -ReferencedAssemblies System.Speech
exit ([ArgusSpeechRunner]::Run("__LANG__"))
`;

function createNativeSpeechController(emit) {
  let proc = null;

  const stop = () => {
    const current = proc;
    proc = null;
    if (!current) return { ok: true, stopped: false };
    try {
      if (current.stdin && !current.stdin.destroyed) {
        current.stdin.write('stop\n');
        current.stdin.end();
      }
    } catch {
      // ignore
    }
    setTimeout(() => {
      try {
        if (!current.killed) current.kill();
      } catch {
        // ignore
      }
    }, 1200).unref();
    return { ok: true, stopped: true };
  };

  const start = (lang = 'zh') => {
    if (process.platform !== 'win32') {
      emit({ type: 'error', message: '当前系统暂不支持离线原生语音识别，请使用系统听写功能' });
      return { ok: false, error: 'unsupported_platform' };
    }
    stop();
    const safeLang = /^[a-zA-Z-]{2,10}$/.test(String(lang || '')) ? String(lang).slice(0, 10) : 'zh';
    const script = SPEECH_PS_TEMPLATE.replace('__LANG__', safeLang);
    const encoded = Buffer.from(script, 'utf16le').toString('base64');

    const child = spawn(
      'powershell.exe',
      ['-NoProfile', '-Sta', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
      {
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
      },
    );
    proc = child;
    let sawEnd = false;
    let stderrBuf = '';

    const rl = readline.createInterface({ input: child.stdout });
    rl.on('line', (line) => {
      const trimmed = String(line || '').trim();
      if (!trimmed.startsWith('{')) return;
      try {
        const msg = JSON.parse(trimmed);
        if (msg.type === 'end') sawEnd = true;
        emit(msg);
      } catch {
        // ignore non-json line
      }
    });

    child.stderr?.on('data', (buf) => {
      stderrBuf = (stderrBuf + buf.toString('utf8')).slice(-2000);
    });

    child.once('error', (err) => {
      if (proc === child) proc = null;
      emit({ type: 'error', message: `无法启动系统语音引擎：${err.message}` });
      if (!sawEnd) {
        sawEnd = true;
        emit({ type: 'end', reason: 'error' });
      }
    });

    child.once('close', (code) => {
      if (proc === child) proc = null;
      if (code && code !== 0 && !sawEnd && stderrBuf.trim()) {
        emit({ type: 'error', message: `系统语音识别异常退出：${stderrBuf.trim().slice(0, 180)}` });
      }
      if (!sawEnd) {
        sawEnd = true;
        emit({ type: 'end', reason: 'closed' });
      }
    });

    return { ok: true, pid: child.pid || 0 };
  };

  return { start, stop };
}

module.exports = { createNativeSpeechController };
