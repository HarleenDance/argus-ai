import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  ArrowUp,
  Check,
  ChevronDown,
  Cpu,
  FileCode2,
  Loader2,
  Mic,
  MicOff,
  Plus,
  Radar,
  Search,
  Settings2,
  Sparkles,
  Trophy,
  X,
} from 'lucide-react';
import { Link } from 'react-router-dom';
import { ApiError, chatApi, llmProvidersApi } from '../../lib/api';
import { startWavRecording, type WavRecorderHandle } from '../../lib/audioRecorder';
import {
  MAX_CHAT_ATTACHMENTS,
  formatAttachmentSize,
  readChatAttachmentFiles,
} from '../../lib/chatAttachments';
import { getDesktopBridge, getStandaloneBridge } from '../../lib/desktopBridge';
import type { ChatSendAttachment, LLMProvider, ViewMode } from '../../types';

interface SpeechRecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((ev: { results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal?: boolean }> }) => void) | null;
  onerror: ((ev: { error?: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}

type SpeechCtor = new () => SpeechRecognitionLike;

function getSpeechRecognitionCtor(): SpeechCtor | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as {
    SpeechRecognition?: SpeechCtor;
    webkitSpeechRecognition?: SpeechCtor;
  };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

function isLocalEndpoint(baseUrl?: string | null): boolean {
  const lower = (baseUrl || '').toLowerCase();
  return lower.includes('11434') || lower.includes('localhost') || lower.includes('127.0.0.1');
}

export interface ModernChatComposerProps {
  value: string;
  onChange: (next: string) => void;
  onSend: () => void;
  disabled?: boolean;
  sending?: boolean;
  placeholder?: string;
  maxLength?: number;
  view?: ViewMode;
  inputTestId?: string;
  sendTestId?: string;
  attachTestId?: string;
  voiceTestId?: string;
  modelTestId?: string;
  attachmentsTrayTestId?: string;

  /** Attachments (images + text/code files) */
  attachments: ChatSendAttachment[];
  onAttachmentsChange: React.Dispatch<React.SetStateAction<ChatSendAttachment[]>>;
  onAttachmentError?: (message: string) => void;

  /** Model selector bound to /api/llm-providers */
  providers: LLMProvider[];
  selectedProviderId: string | null;
  fallbackModelLabel?: string | null;
  onSelectProvider: (provider: LLMProvider) => void;
  switchingProvider?: boolean;

  /**
   * When provided (e.g. Workspace IDE mode matching Reference Image 3), renders:
   * - Slim top utility bar inside composer (+ attach + leftExtras)
   * - Clean textarea
   * - Bottom IDE control bar: [bottomLeftControls] ... [ModelPicker] [Mic] [Send]
   */
  bottomLeftControls?: React.ReactNode;

  /** Optional extra slots */
  leftExtras?: React.ReactNode;
  rightControls?: React.ReactNode;
  topOverlay?: React.ReactNode;

  /** Optional keyboard interceptor (e.g. @-mention menu in Workspace) */
  onKeyDownExtra?: (e: React.KeyboardEvent<HTMLTextAreaElement>) => boolean;
}

export const ModernChatComposer: React.FC<ModernChatComposerProps> = ({
  value,
  onChange,
  onSend,
  disabled = false,
  sending = false,
  placeholder = '输入需求或问题（Enter 发送，Shift+Enter 换行，支持粘贴截图与语音输入）...',
  maxLength = 8000,
  view = 'user',
  inputTestId = 'modern-chat-input',
  sendTestId = 'modern-chat-send-btn',
  attachTestId = 'modern-chat-attach-btn',
  voiceTestId = 'modern-chat-voice-btn',
  modelTestId = 'modern-chat-model-select',
  attachmentsTrayTestId = 'composer-attachments-tray',
  attachments,
  onAttachmentsChange,
  onAttachmentError,
  providers,
  selectedProviderId,
  fallbackModelLabel,
  onSelectProvider,
  switchingProvider = false,
  bottomLeftControls,
  leftExtras,
  rightControls,
  topOverlay,
  onKeyDownExtra,
}) => {
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const modelMenuRef = useRef<HTMLDivElement | null>(null);
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const nativeSpeechUnsubRef = useRef<(() => void) | null>(null);
  const wavRecorderRef = useRef<WavRecorderHandle | null>(null);
  const valueRef = useRef(value);
  valueRef.current = value;

  const [modelOpen, setModelOpen] = useState(false);
  const [modelQuery, setModelQuery] = useState('');
  const [probingOllama, setProbingOllama] = useState(false);
  const [ollamaNotice, setOllamaNotice] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [listening, setListening] = useState(false);
  const [transcribing, setTranscribing] = useState(false);
  const [voiceMode, setVoiceMode] = useState<'wav' | 'native' | 'web' | null>(null);
  const [micLevel, setMicLevel] = useState(0);
  const [recordSec, setRecordSec] = useState(0);
  const [interimSpeech, setInterimSpeech] = useState('');
  const [speechEngineLabel, setSpeechEngineLabel] = useState<string | null>(null);
  const [voiceHint, setVoiceHint] = useState<string | null>(null);
  const [voiceSuccess, setVoiceSuccess] = useState<string | null>(null);

  const nativeSpeechBridge = getStandaloneBridge()?.speech ?? getDesktopBridge()?.speech ?? null;
  const hasNeuralAsrCandidate = providers.length > 0;
  const speechSupported =
    hasNeuralAsrCandidate || Boolean(nativeSpeechBridge) || getSpeechRecognitionCtor() !== null;
  const canSend = (value.trim().length > 0 || attachments.length > 0) && !disabled && !sending;
  const useIdeFooterLayout = Boolean(bottomLeftControls);

  // Auto-grow textarea cleanly
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    const minH = useIdeFooterLayout ? 32 : 40;
    const nextHeight = Math.max(minH, Math.min(el.scrollHeight, 156));
    el.style.height = `${nextHeight}px`;
  }, [value, useIdeFooterLayout]);

  // Close model dropdown on outside click or Escape
  useEffect(() => {
    if (!modelOpen) return;
    const onDown = (ev: MouseEvent) => {
      if (modelMenuRef.current && !modelMenuRef.current.contains(ev.target as Node)) {
        setModelOpen(false);
      }
    };
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') setModelOpen(false);
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [modelOpen]);

  // Stop speech recognition & mic recording on unmount
  useEffect(() => {
    return () => {
      try {
        recognitionRef.current?.stop();
      } catch {
        // ignore
      }
      if (wavRecorderRef.current) {
        wavRecorderRef.current.cancel();
        wavRecorderRef.current = null;
      }
      if (nativeSpeechUnsubRef.current) {
        nativeSpeechUnsubRef.current();
        nativeSpeechUnsubRef.current = null;
        void (getStandaloneBridge()?.speech ?? getDesktopBridge()?.speech)?.stop().catch(() => {});
      }
    };
  }, []);

  const selectedProvider =
    providers.find((p) => p.id === selectedProviderId) ??
    providers.find((p) => p.is_active) ??
    null;

  const filteredProviders = useMemo(() => {
    const q = modelQuery.trim().toLowerCase();
    if (!q) return providers;
    return providers.filter(
      (p) =>
        p.name.toLowerCase().includes(q) ||
        p.model.toLowerCase().includes(q) ||
        (p.base_url || '').toLowerCase().includes(q),
    );
  }, [providers, modelQuery]);

  const displayModelFull = selectedProvider
    ? selectedProvider.name && selectedProvider.name !== selectedProvider.model
      ? `${selectedProvider.name} · ${selectedProvider.model}`
      : selectedProvider.model
    : fallbackModelLabel || '未配置模型';

  const displayModelShort = selectedProvider
    ? selectedProvider.model || selectedProvider.name
    : fallbackModelLabel || '选择模型';

  const handleProbeOllama = async () => {
    if (probingOllama) return;
    setProbingOllama(true);
    setOllamaNotice(null);
    try {
      const res = await llmProvidersApi.discoverOllama(view);
      if (res.reachable && res.models.length > 0) {
        const names = res.models.slice(0, 3).map((m) => m.name).join('、');
        setOllamaNotice(`检测到 ${res.models.length} 个本机 Ollama 模型（${names}），可点击右侧「管理」一键接入`);
      } else if (res.reachable) {
        setOllamaNotice('本机 Ollama 已运行，但尚未 pull 模型（可运行 ollama pull qwen2.5-coder）');
      } else {
        setOllamaNotice('未检测到本机 Ollama 服务（127.0.0.1:11434 未运行）');
      }
    } catch {
      setOllamaNotice('探测本机 Ollama 失败，请前往模型配置页检查');
    } finally {
      setProbingOllama(false);
    }
  };

  const handleAddFiles = async (fileList: FileList | File[] | null) => {
    const { added, error } = await readChatAttachmentFiles(fileList, attachments.length);
    if (error && onAttachmentError) onAttachmentError(error);
    if (added.length > 0) {
      onAttachmentsChange((prev) => [...prev, ...added].slice(0, MAX_CHAT_ATTACHMENTS));
    }
  };

  const handlePaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const items = e.clipboardData?.items;
    if (!items) return;
    const imageFiles: File[] = [];
    for (let i = 0; i < items.length; i += 1) {
      const item = items[i];
      if (item.kind === 'file' && item.type.startsWith('image/')) {
        const f = item.getAsFile();
        if (f) imageFiles.push(f);
      }
    }
    if (imageFiles.length > 0) {
      e.preventDefault();
      void handleAddFiles(imageFiles);
    }
  };

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragging(false);
    if (e.dataTransfer?.files?.length) {
      void handleAddFiles(e.dataTransfer.files);
    }
  };

  const stopNativeSpeech = () => {
    if (nativeSpeechUnsubRef.current) {
      nativeSpeechUnsubRef.current();
      nativeSpeechUnsubRef.current = null;
    }
    if (nativeSpeechBridge) {
      void nativeSpeechBridge.stop().catch(() => {});
    }
    setListening(false);
    setVoiceMode(null);
    setInterimSpeech('');
    setSpeechEngineLabel(null);
  };

  const cancelRecording = () => {
    if (wavRecorderRef.current) {
      wavRecorderRef.current.cancel();
      wavRecorderRef.current = null;
    }
    stopNativeSpeech();
    try {
      recognitionRef.current?.stop();
    } catch {
      // ignore
    }
    setListening(false);
    setVoiceMode(null);
    setMicLevel(0);
    setRecordSec(0);
  };

  const toggleVoice = async () => {
    if (transcribing) return;
    setVoiceHint(null);
    setVoiceSuccess(null);

    if (listening) {
      // Finish WAV recording -> send to high-accuracy neural ASR (/api/chat/transcribe)
      if (voiceMode === 'wav' && wavRecorderRef.current) {
        const recorder = wavRecorderRef.current;
        wavRecorderRef.current = null;
        setListening(false);
        setVoiceMode(null);
        setMicLevel(0);
        try {
          const wav = await recorder.stop();
          if (wav.durationMs < 350 || wav.peakLevel < 0.002) {
            setVoiceHint('未检测到有效语音（说话时间太短或麦克风静音），请靠近麦克风重试');
            window.setTimeout(() => setVoiceHint(null), 5000);
            return;
          }
          setTranscribing(true);
          const res = await chatApi.transcribeAudio(view, {
            audio_base64: wav.base64,
            filename: 'speech.wav',
            mime_type: 'audio/wav',
            provider_id: selectedProvider?.id ?? null,
            language: 'zh',
          });
          const transcript = (res.text || '').trim();
          if (!transcript) {
            setVoiceHint('未识别到清晰语句，请再说一遍');
            window.setTimeout(() => setVoiceHint(null), 5000);
            return;
          }
          const baseText = valueRef.current;
          const prefix = baseText.trim() ? `${baseText.trimEnd()} ` : '';
          onChange(`${prefix}${transcript}`.slice(0, maxLength));
          setVoiceSuccess(`已精准转写 · ${res.model}（${(res.latency_ms / 1000).toFixed(1)}s）`);
          window.setTimeout(() => setVoiceSuccess(null), 3500);
        } catch (err) {
          const msg =
            err instanceof ApiError
              ? err.message
              : err instanceof Error
                ? err.message
                : '高精度语音转写失败，请稍后重试';
          setVoiceHint(msg);
          window.setTimeout(() => setVoiceHint(null), 7000);
        } finally {
          setTranscribing(false);
          setRecordSec(0);
        }
        return;
      }

      if (nativeSpeechUnsubRef.current) {
        stopNativeSpeech();
        return;
      }
      try {
        recognitionRef.current?.stop();
      } catch {
        // ignore
      }
      setListening(false);
      setVoiceMode(null);
      setInterimSpeech('');
      setSpeechEngineLabel(null);
      return;
    }

    // Priority 1: High-accuracy Neural ASR (Web Audio 16kHz WAV -> /api/chat/transcribe -> Zhipu glm-asr-2512 / Whisper / SenseVoice)
    if (
      hasNeuralAsrCandidate &&
      typeof navigator !== 'undefined' &&
      typeof navigator.mediaDevices?.getUserMedia === 'function'
    ) {
      try {
        setRecordSec(0);
        setMicLevel(0);
        const recorder = await startWavRecording({
          onLevel: (lvl) => setMicLevel(lvl),
          onTick: (sec) => setRecordSec(sec),
        });
        wavRecorderRef.current = recorder;
        setVoiceMode('wav');
        setSpeechEngineLabel('高精度神经语音录音');
        setListening(true);
        return;
      } catch (err) {
        const reason =
          err instanceof Error && /permission|denied|notallowed/i.test(err.message)
            ? '未授予麦克风权限：请在浏览器地址栏或 Windows 隐私设置中允许麦克风访问'
            : `无法打开麦克风录音（${err instanceof Error ? err.message : '未知错误'}）`;
        setVoiceHint(reason);
        window.setTimeout(() => setVoiceHint(null), 6000);
        return;
      }
    }

    // Priority 2: Fallback to offline native Windows speech when no BYOK ASR provider is configured
    if (nativeSpeechBridge) {
      const baseText = valueRef.current;
      let committed = '';
      setListening(true);
      setVoiceMode('native');
      setInterimSpeech('');
      setSpeechEngineLabel('本机基础离线识别（配置智谱/OpenAI/硅基流动可开启高精度转写）');

      const unsub = nativeSpeechBridge.onEvent((ev) => {
        if (ev.type === 'ready') {
          setSpeechEngineLabel(ev.recognizer ? `本机离线识别 (${ev.recognizer})` : '本机离线语音已就绪');
          return;
        }
        if (ev.type === 'interim') {
          const text = ev.text || '';
          setInterimSpeech(text);
          const prefix = baseText.trim() ? `${baseText.trimEnd()} ` : '';
          onChange(`${prefix}${committed}${text}`.slice(0, maxLength));
          return;
        }
        if (ev.type === 'final') {
          const text = ev.text || '';
          if (text) {
            committed = committed ? `${committed}${text}` : text;
            setInterimSpeech('');
            const prefix = baseText.trim() ? `${baseText.trimEnd()} ` : '';
            onChange(`${prefix}${committed}`.slice(0, maxLength));
          }
          return;
        }
        if (ev.type === 'error') {
          const msg = ev.message || '系统语音识别失败，请检查麦克风设备或使用 Win+H 系统听写';
          setVoiceHint(msg);
          window.setTimeout(() => setVoiceHint(null), 6000);
          return;
        }
        if (ev.type === 'end') {
          if (nativeSpeechUnsubRef.current) {
            nativeSpeechUnsubRef.current();
            nativeSpeechUnsubRef.current = null;
          }
          setListening(false);
          setVoiceMode(null);
          setInterimSpeech('');
          setSpeechEngineLabel(null);
        }
      });
      nativeSpeechUnsubRef.current = unsub;

      try {
        const res = await nativeSpeechBridge.start('zh');
        if (!res?.ok) {
          stopNativeSpeech();
          const msg = res?.error || '无法启动本机语音识别引擎，请使用系统 Win+H 语音输入';
          setVoiceHint(msg);
          window.setTimeout(() => setVoiceHint(null), 6000);
        }
      } catch (err) {
        stopNativeSpeech();
        const msg = err instanceof Error ? err.message : '无法启动本机语音识别引擎';
        setVoiceHint(msg);
        window.setTimeout(() => setVoiceHint(null), 6000);
      }
      return;
    }

    // Priority 3: Standard Web Browser Web Speech API
    const Ctor = getSpeechRecognitionCtor();
    if (!Ctor) {
      const msg = '当前运行环境不支持浏览器 Web Speech 语音识别（可在新版 Chrome / Edge 使用，或配置智谱/OpenAI 模型启用高精度语音）';
      setVoiceHint(msg);
      if (onAttachmentError) onAttachmentError(msg);
      window.setTimeout(() => setVoiceHint(null), 5000);
      return;
    }

    if (typeof navigator !== 'undefined' && typeof navigator.mediaDevices?.getUserMedia === 'function') {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        stream.getTracks().forEach((t) => t.stop());
      } catch {
        const msg = '未授予麦克风权限：请点击浏览器地址栏左侧权限图标允许麦克风，或检查 Windows 隐私设置 → 麦克风';
        setVoiceHint(msg);
        window.setTimeout(() => setVoiceHint(null), 6000);
        return;
      }
    }

    try {
      const rec = new Ctor();
      rec.lang = 'zh-CN';
      rec.continuous = true;
      rec.interimResults = true;
      const baseText = valueRef.current;
      let committed = '';

      rec.onresult = (ev) => {
        let finalChunk = '';
        let interimChunk = '';
        for (let i = 0; i < ev.results.length; i += 1) {
          const item = ev.results[i];
          const text = item[0]?.transcript ?? '';
          if (item.isFinal) finalChunk += text;
          else interimChunk += text;
        }
        committed = finalChunk;
        setInterimSpeech(interimChunk);
        const prefix = baseText.trim() ? `${baseText.trimEnd()} ` : '';
        onChange(`${prefix}${committed}${interimChunk}`.slice(0, maxLength));
      };

      rec.onerror = (ev) => {
        const code = ev.error || 'unknown';
        const reason =
          code === 'not-allowed'
            ? '未授予麦克风权限：请在浏览器地址栏或系统隐私设置中允许麦克风访问'
            : code === 'network'
              ? '浏览器在线语音服务网络连接失败（离线环境可配置智谱 GLM / OpenAI 启用高精度语音或使用 Win+H）'
              : code === 'no-speech'
                ? '未检测到语音输入，请靠近麦克风重试'
                : `语音识别中断（${code}）`;
        setVoiceHint(reason);
        setListening(false);
        setVoiceMode(null);
        setInterimSpeech('');
        window.setTimeout(() => setVoiceHint(null), 5000);
      };

      rec.onend = () => {
        setListening(false);
        setVoiceMode(null);
        setInterimSpeech('');
      };

      recognitionRef.current = rec;
      rec.start();
      setVoiceMode('web');
      setListening(true);
    } catch {
      const msg = '无法启动语音识别，请检查麦克风设备或使用 Win+H 系统听写';
      setVoiceHint(msg);
      setListening(false);
      setVoiceMode(null);
      window.setTimeout(() => setVoiceHint(null), 5000);
    }
  };

  const renderModelPicker = (alignRight: boolean) => (
    <div className={alignRight ? 'min-w-0' : 'relative min-w-0'} ref={modelMenuRef}>
      <button
        type="button"
        data-testid={modelTestId}
        disabled={switchingProvider}
        onClick={() => {
          setModelOpen((o) => !o);
          setOllamaNotice(null);
        }}
        title={`当前 AI 模型：${displayModelFull}（点击切换已配置的模型）`}
        className={[
          'inline-flex h-7 items-center gap-1 rounded-lg px-1.5 text-[11px] font-medium text-slate-700 transition-colors hover:bg-slate-100 dark:text-zinc-200 dark:hover:bg-white/[0.07]',
          alignRight ? 'max-w-[98px]' : 'max-w-[148px]',
        ].join(' ')}
      >
        {switchingProvider ? (
          <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-indigo-500" />
        ) : (
          <Sparkles className="h-3.5 w-3.5 shrink-0 text-indigo-500 dark:text-sky-400" />
        )}
        <span className="truncate">{displayModelShort}</span>
        <ChevronDown className="h-3 w-3 shrink-0 opacity-60" />
      </button>

      {modelOpen && (
        <div
          data-testid="composer-model-menu"
          className={[
            'absolute bottom-full z-50 mb-2 w-[280px] max-w-[calc(100%-8px)] overflow-hidden rounded-2xl border border-slate-200/90 bg-white shadow-2xl dark:border-zinc-700/90 dark:bg-[#1e2028]',
            alignRight ? 'right-2' : 'left-0',
          ].join(' ')}
        >
          <div className="flex items-center justify-between border-b border-slate-100 px-3 py-2.5 dark:border-zinc-800/90">
            <div className="flex items-center gap-1.5">
              <Cpu className="h-3.5 w-3.5 text-indigo-500 dark:text-sky-400" />
              <span className="text-[11.5px] font-semibold text-slate-700 dark:text-zinc-200">
                AI 模型切换
              </span>
              <span className="rounded-full bg-slate-100 px-1.5 py-0.2 font-mono text-[10px] text-slate-500 dark:bg-zinc-800 dark:text-zinc-400">
                {providers.length}
              </span>
            </div>
            <Link
              to="/models"
              onClick={() => setModelOpen(false)}
              className="inline-flex items-center gap-1 text-[11px] font-medium text-indigo-600 hover:underline dark:text-indigo-400"
            >
              <Settings2 className="h-3 w-3" />
              管理
            </Link>
          </div>

          {providers.length > 4 && (
            <div className="border-b border-slate-100 px-2.5 py-1.5 dark:border-zinc-800/90">
              <div className="relative">
                <Search className="pointer-events-none absolute left-2 top-1/2 h-3 w-3 -translate-y-1/2 text-slate-400" />
                <input
                  type="text"
                  value={modelQuery}
                  onChange={(e) => setModelQuery(e.target.value)}
                  placeholder="搜索模型名称或提供商..."
                  className="w-full rounded-lg border border-slate-200 bg-slate-50 py-1 pl-6 pr-2 text-[11px] text-slate-700 focus:border-indigo-400 focus:outline-none dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200"
                />
              </div>
            </div>
          )}

          <div className="argus-slim-scroll max-h-56 overflow-y-auto p-1.5">
            {filteredProviders.length === 0 ? (
              <div className="px-2.5 py-4 text-center text-[11px] text-slate-400 dark:text-zinc-500">
                {providers.length === 0 ? '尚未添加 BYOK 模型配置' : '无匹配的模型配置'}
                <div className="mt-2">
                  <Link
                    to="/models"
                    onClick={() => setModelOpen(false)}
                    className="inline-flex items-center gap-1 rounded-lg bg-indigo-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-indigo-500"
                  >
                    前往模型配置 →
                  </Link>
                </div>
              </div>
            ) : (
              filteredProviders.map((p) => {
                const active = selectedProvider?.id === p.id;
                const local = isLocalEndpoint(p.base_url);
                return (
                  <button
                    key={p.id}
                    type="button"
                    data-testid={`composer-model-option-${p.id}`}
                    onClick={() => {
                      setModelOpen(false);
                      onSelectProvider(p);
                    }}
                    className={[
                      'flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-left transition-colors',
                      active
                        ? 'bg-indigo-50/90 text-indigo-700 dark:bg-white/[0.08] dark:text-zinc-50'
                        : 'text-slate-700 hover:bg-slate-50 dark:text-zinc-200 dark:hover:bg-white/[0.04]',
                    ].join(' ')}
                  >
                    <span
                      className={[
                        'h-2 w-2 shrink-0 rounded-full',
                        active
                          ? 'bg-emerald-500 shadow-[0_0_8px_rgba(16,185,129,0.75)]'
                          : 'bg-slate-300 dark:bg-zinc-600',
                      ].join(' ')}
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span className="truncate text-[12px] font-semibold">{p.name}</span>
                        <span
                          className={[
                            'shrink-0 rounded px-1 py-0.2 text-[9px] font-medium',
                            local
                              ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                              : 'bg-sky-500/15 text-sky-700 dark:text-sky-300',
                          ].join(' ')}
                        >
                          {local ? '本机' : '云端'}
                        </span>
                      </div>
                      <div className="truncate font-mono text-[10px] text-slate-400 dark:text-zinc-400">
                        {p.model}
                      </div>
                    </div>
                    {active && <Check className="h-3.5 w-3.5 shrink-0 text-emerald-500 dark:text-emerald-400" />}
                  </button>
                );
              })
            )}
          </div>

          {ollamaNotice && (
            <div className="border-t border-slate-100 bg-slate-50/80 px-3 py-2 text-[10.5px] leading-relaxed text-slate-600 dark:border-zinc-800 dark:bg-zinc-900/70 dark:text-zinc-300">
              {ollamaNotice}
            </div>
          )}

          {/* Quick model utilities footer */}
          <div className="flex items-center justify-between gap-2 border-t border-slate-100 bg-slate-50/60 px-2.5 py-2 dark:border-zinc-800/90 dark:bg-[#171920]">
            <button
              type="button"
              data-testid="composer-probe-ollama-btn"
              disabled={probingOllama}
              onClick={() => void handleProbeOllama()}
              className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[10.5px] font-medium text-slate-600 transition-colors hover:bg-slate-200/70 hover:text-slate-900 disabled:opacity-50 dark:text-zinc-300 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
            >
              {probingOllama ? (
                <Loader2 className="h-3 w-3 animate-spin text-emerald-500" />
              ) : (
                <Radar className="h-3 w-3 text-emerald-500" />
              )}
              <span>探测本机 Ollama</span>
            </button>
            <Link
              to="/arena"
              onClick={() => setModelOpen(false)}
              className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[10.5px] font-medium text-slate-500 transition-colors hover:bg-slate-200/70 hover:text-indigo-600 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-indigo-300"
            >
              <Trophy className="h-3 w-3" />
              <span>竞技场</span>
            </Link>
          </div>
        </div>
      )}
    </div>
  );

  return (
    <div className="relative">
      {topOverlay}

      {/* Hidden file input shared by both layouts */}
      <input
        ref={fileInputRef}
        type="file"
        multiple
        accept="image/*,.md,.txt,.py,.js,.ts,.tsx,.jsx,.json,.csv,.yaml,.yml,.xml,.html,.css,.sql,.sh,.ini,.toml,.log,.java,.go,.rs,.c,.cpp,text/*"
        className="hidden"
        onChange={(e) => {
          void handleAddFiles(e.target.files);
          e.target.value = '';
        }}
      />

      {/* Voice listening / transcribing / feedback strip */}
      {(listening || transcribing || voiceHint || voiceSuccess) && (
        <div
          data-testid="composer-voice-status"
          className={[
            'mb-1.5 flex items-center gap-2 rounded-xl border px-3 py-1.5 text-[11px]',
            listening
              ? 'border-rose-300/70 bg-rose-50/90 text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300'
              : transcribing
                ? 'border-indigo-300/70 bg-indigo-50/90 text-indigo-700 dark:border-indigo-500/30 dark:bg-indigo-500/10 dark:text-indigo-300'
                : voiceSuccess
                  ? 'border-emerald-300/70 bg-emerald-50/90 text-emerald-700 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-300'
                  : 'border-amber-300/70 bg-amber-50/90 text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-300',
          ].join(' ')}
        >
          {listening ? (
            <>
              <span className="flex h-3.5 items-end gap-[2px]">
                {[0.55, 1, 0.75, 0.9].map((factor, i) => (
                  <span
                    key={i}
                    className={
                      voiceMode === 'wav'
                        ? 'w-[2.5px] rounded-full bg-rose-500 transition-all duration-75'
                        : 'argus-wave-bar h-3 w-[2px] rounded-full bg-rose-500'
                    }
                    style={
                      voiceMode === 'wav'
                        ? { height: `${Math.max(25, Math.min(100, Math.round((0.18 + micLevel * factor) * 100)))}%` }
                        : { animationDelay: `${i * 120}ms` }
                    }
                  />
                ))}
              </span>
              <span className="min-w-0 flex-1 truncate">
                {voiceMode === 'wav'
                  ? `录音中 ${String(Math.floor(recordSec / 60)).padStart(2, '0')}:${String(recordSec % 60).padStart(2, '0')} · 高精度 AI 语音转写，说完点击右侧结束`
                  : `${speechEngineLabel ? `${speechEngineLabel}：` : '正在实时语音识别：'}${interimSpeech || '请开始说话…'}`}
              </span>
              <button
                type="button"
                onClick={cancelRecording}
                className="shrink-0 rounded-md border border-rose-300/70 px-1.5 py-0.5 text-[10px] font-medium text-rose-600 hover:bg-rose-100 dark:border-rose-500/35 dark:text-rose-300 dark:hover:bg-rose-500/20"
              >
                取消
              </button>
              <button
                type="button"
                onClick={() => void toggleVoice()}
                className="shrink-0 rounded-md bg-rose-500 px-2 py-0.5 text-[10px] font-medium text-white hover:bg-rose-600"
              >
                {voiceMode === 'wav' ? '完成并转写' : '结束录音'}
              </button>
            </>
          ) : transcribing ? (
            <>
              <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-indigo-500" />
              <span className="min-w-0 flex-1 truncate">
                正在使用高精度神经网络语音模型（{selectedProvider?.name || 'AI ASR'}）转写中…
              </span>
            </>
          ) : voiceSuccess ? (
            <>
              <Check className="h-3.5 w-3.5 shrink-0 text-emerald-500" />
              <span className="min-w-0 flex-1 truncate">{voiceSuccess}</span>
            </>
          ) : (
            <span className="min-w-0 flex-1">{voiceHint}</span>
          )}
        </div>
      )}

      {/* Sleek floating composer card (Reference Images 2 & 3) */}
      <div
        data-testid="modern-chat-composer"
        onDragOver={(e) => {
          e.preventDefault();
          if (!dragging) setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={handleDrop}
        className={[
          'rounded-[18px] border bg-white shadow-sm transition-all duration-150 dark:bg-[#191b22]',
          dragging
            ? 'border-indigo-500 ring-2 ring-indigo-500/25'
            : 'border-slate-200/90 focus-within:border-indigo-400/90 focus-within:ring-2 focus-within:ring-indigo-500/15 dark:border-zinc-700/80 dark:focus-within:border-indigo-400/70',
        ].join(' ')}
      >
        {/* Top utility row in IDE footer layout (Reference Image 3 top bar: + attach, instruction picker) */}
        {useIdeFooterLayout && (
          <div className="flex items-center justify-between gap-1.5 border-b border-slate-100/90 px-2.5 py-1.5 dark:border-zinc-800/80">
            <div className="flex min-w-0 items-center gap-1">
              <button
                type="button"
                data-testid={attachTestId}
                disabled={disabled || sending || attachments.length >= MAX_CHAT_ATTACHMENTS}
                onClick={() => fileInputRef.current?.click()}
                title={`上传图片或代码附件（最多 ${MAX_CHAT_ATTACHMENTS} 个，也支持直接粘贴截图或拖拽）`}
                className="inline-flex h-6 items-center gap-1 rounded-md border border-slate-200/80 bg-slate-50/70 px-2 text-[11px] text-slate-600 transition-colors hover:border-indigo-300 hover:text-indigo-700 disabled:opacity-40 dark:border-zinc-700/80 dark:bg-zinc-800/60 dark:text-zinc-300 dark:hover:border-zinc-600 dark:hover:text-zinc-100"
              >
                <Plus className="h-3 w-3" />
                <span>添加附件</span>
              </button>
              {leftExtras}
            </div>
            <span className="hidden truncate text-[10px] text-slate-400 sm:inline dark:text-zinc-500">
              @ 引用文件 · 粘贴截图
            </span>
          </div>
        )}

        {/* Top attachment preview tray */}
        {attachments.length > 0 && (
          <div
            data-testid={attachmentsTrayTestId}
            className="flex flex-wrap items-center gap-2 border-b border-slate-100 px-3 py-2 dark:border-zinc-800/90"
          >
            {attachments.map((att, idx) => {
              const isImg = att.mime_type.startsWith('image/') && Boolean(att.data_base64);
              return isImg ? (
                <div
                  key={`${att.filename}-${idx}`}
                  className="group relative h-12 w-12 shrink-0 rounded-xl border border-slate-200/90 bg-slate-100 p-0.5 dark:border-zinc-700 dark:bg-zinc-900"
                  title={`${att.filename} (${formatAttachmentSize(att.size)})`}
                >
                  <img
                    src={`data:${att.mime_type};base64,${att.data_base64}`}
                    alt={att.filename}
                    className="h-full w-full rounded-[9px] object-cover"
                  />
                  <button
                    type="button"
                    aria-label={`移除图片 ${att.filename}`}
                    onClick={() => onAttachmentsChange((prev) => prev.filter((_, i) => i !== idx))}
                    className="absolute -right-1.5 -top-1.5 flex h-4 w-4 items-center justify-center rounded-full border border-slate-200 bg-zinc-900 text-white shadow hover:bg-rose-600 dark:border-zinc-600"
                  >
                    <X className="h-2.5 w-2.5" />
                  </button>
                </div>
              ) : (
                <div
                  key={`${att.filename}-${idx}`}
                  className="inline-flex max-w-[180px] items-center gap-1.5 rounded-xl border border-slate-200/90 bg-slate-50 px-2.5 py-1.5 text-[11px] text-slate-700 dark:border-zinc-700 dark:bg-zinc-800/80 dark:text-zinc-200"
                >
                  <FileCode2 className="h-3.5 w-3.5 shrink-0 text-indigo-500" />
                  <span className="truncate font-mono">{att.filename}</span>
                  <span className="shrink-0 text-[10px] text-slate-400 dark:text-zinc-500">
                    {formatAttachmentSize(att.size)}
                  </span>
                  <button
                    type="button"
                    aria-label={`移除附件 ${att.filename}`}
                    onClick={() => onAttachmentsChange((prev) => prev.filter((_, i) => i !== idx))}
                    className="shrink-0 rounded-full p-0.5 text-slate-400 hover:bg-rose-500/15 hover:text-rose-500"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </div>
              );
            })}
          </div>
        )}

        {/* Middle clean borderless auto-grow textarea */}
        <div className={useIdeFooterLayout ? 'px-3 pb-0.5 pt-1.5' : 'px-3.5 pb-1 pt-2.5'}>
          <textarea
            ref={textareaRef}
            rows={1}
            value={value}
            maxLength={maxLength}
            disabled={disabled || sending}
            data-testid={inputTestId}
            onChange={(e) => onChange(e.target.value)}
            onPaste={handlePaste}
            onKeyDown={(e) => {
              if (onKeyDownExtra && onKeyDownExtra(e)) return;
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                if (canSend) onSend();
              }
            }}
            placeholder={placeholder}
            className="argus-slim-scroll block w-full resize-none border-0 bg-transparent text-[13px] leading-relaxed text-slate-800 placeholder:text-slate-400 focus:outline-none disabled:opacity-50 dark:text-zinc-100 dark:placeholder:text-zinc-500"
          />
        </div>

        {/* Bottom unified control bar */}
        {useIdeFooterLayout ? (
          <div className="relative flex flex-wrap items-center justify-between gap-x-1 gap-y-1.5 px-2 pb-2 pt-1">
            {/* Left: Sandbox Approval Picker + Grouped Agent Selector (Reference Images 3 & 4) */}
            <div className="flex min-w-0 items-center gap-0.5">
              {bottomLeftControls}
            </div>

            {/* Right: Optimized Model Selector + Mic + Send Button */}
            <div className="ml-auto flex shrink-0 items-center gap-0.5">
              {renderModelPicker(true)}
              {rightControls}

              <button
                type="button"
                data-testid={voiceTestId}
                disabled={disabled || sending || transcribing}
                onClick={() => void toggleVoice()}
                title={
                  transcribing
                    ? '正在高精度转写语音…'
                    : listening
                      ? '点击完成录音并转写文字'
                      : hasNeuralAsrCandidate
                        ? '高精度 AI 语音转写（支持中英混合与代码术语，点一下开始，说完再点结束）'
                        : speechSupported
                          ? '语音识别转文字'
                          : '语音输入（点击查看当前环境提示）'
                }
                className={[
                  'inline-flex h-7 w-7 items-center justify-center rounded-lg transition-all',
                  listening
                    ? 'bg-rose-500/15 text-rose-600 ring-2 ring-rose-500/30 dark:text-rose-400'
                    : transcribing
                      ? 'bg-indigo-500/15 text-indigo-600 dark:text-indigo-400'
                      : 'text-slate-500 hover:bg-slate-100 hover:text-slate-900 dark:text-zinc-400 dark:hover:bg-white/[0.07] dark:hover:text-zinc-100',
                ].join(' ')}
              >
                {transcribing ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : listening ? (
                  <MicOff className="h-3.5 w-3.5" />
                ) : (
                  <Mic className="h-3.5 w-3.5" />
                )}
              </button>

              <button
                type="button"
                data-testid={sendTestId}
                disabled={!canSend}
                onClick={onSend}
                title="发送消息 (Enter)"
                className="inline-flex h-7 w-7 items-center justify-center rounded-lg bg-blue-600 text-white shadow-sm transition-all hover:bg-blue-500 active:scale-95 disabled:cursor-not-allowed disabled:bg-slate-200 disabled:text-slate-400 dark:bg-blue-500 dark:hover:bg-blue-400 dark:disabled:bg-zinc-800 dark:disabled:text-zinc-500"
              >
                {sending ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <ArrowUp className="h-3.5 w-3.5" />
                )}
              </button>
            </div>
          </div>
        ) : (
          <div className="flex items-center justify-between gap-1 px-2.5 pb-2 pt-1">
            <div className="flex min-w-0 flex-1 items-center gap-0.5">
              <button
                type="button"
                data-testid={attachTestId}
                disabled={disabled || sending || attachments.length >= MAX_CHAT_ATTACHMENTS}
                onClick={() => fileInputRef.current?.click()}
                title={`上传图片或代码附件（最多 ${MAX_CHAT_ATTACHMENTS} 个，也支持直接粘贴截图或拖拽）`}
                className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-900 disabled:opacity-40 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
              >
                <Plus className="h-4 w-4" />
              </button>

              {renderModelPicker(false)}
              {leftExtras}
            </div>

            <div className="flex shrink-0 items-center gap-1">
              {rightControls}

              <button
                type="button"
                data-testid={voiceTestId}
                disabled={disabled || sending || transcribing}
                onClick={() => void toggleVoice()}
                title={
                  transcribing
                    ? '正在高精度转写语音…'
                    : listening
                      ? '点击完成录音并转写文字'
                      : hasNeuralAsrCandidate
                        ? '高精度 AI 语音转写（支持中英混合与代码术语，点一下开始，说完再点结束）'
                        : speechSupported
                          ? '语音识别转文字'
                          : '语音输入（点击查看当前环境提示）'
                }
                className={[
                  'inline-flex h-8 w-8 items-center justify-center rounded-full transition-all',
                  listening
                    ? 'bg-rose-500/15 text-rose-600 ring-2 ring-rose-500/30 dark:text-rose-400'
                    : transcribing
                      ? 'bg-indigo-500/15 text-indigo-600 dark:text-indigo-400'
                      : 'text-slate-500 hover:bg-slate-100 hover:text-slate-900 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100',
                ].join(' ')}
              >
                {transcribing ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : listening ? (
                  <MicOff className="h-4 w-4" />
                ) : (
                  <Mic className="h-4 w-4" />
                )}
              </button>

              <button
                type="button"
                data-testid={sendTestId}
                disabled={!canSend}
                onClick={onSend}
                title="发送消息 (Enter)"
                className="inline-flex h-8 w-8 items-center justify-center rounded-full bg-blue-600 text-white shadow-sm transition-all hover:bg-blue-500 active:scale-95 disabled:cursor-not-allowed disabled:bg-slate-200 disabled:text-slate-400 dark:bg-blue-500 dark:hover:bg-blue-400 dark:disabled:bg-zinc-800 dark:disabled:text-zinc-500"
              >
                {sending ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <ArrowRight className="h-4 w-4" />
                )}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

export default ModernChatComposer;
