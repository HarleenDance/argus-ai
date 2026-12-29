/**
 * Customizable AI Assistant identity (display name + avatar preset or uploaded image).
 * Stored locally per browser/desktop profile and broadcast live via CustomEvent so
 * changes in Settings take effect immediately in Workspace and Chat pages.
 */
import { useEffect, useState } from 'react';

export type AiAvatarPresetId = 'nebula' | 'cyber' | 'aurora' | 'emerald' | 'amber' | 'obsidian';

export interface AiIdentityConfig {
  name: string;
  avatarPreset: AiAvatarPresetId;
  customAvatarDataUrl: string | null;
}

export interface AiAvatarPresetMeta {
  id: AiAvatarPresetId;
  label: string;
  gradient: string;
  ring: string;
  badgeText: string;
}

export const AI_AVATAR_PRESETS: AiAvatarPresetMeta[] = [
  {
    id: 'nebula',
    label: '星云紫蓝',
    gradient: 'from-indigo-500 via-violet-500 to-fuchsia-500',
    ring: 'ring-indigo-400/40',
    badgeText: 'AI',
  },
  {
    id: 'cyber',
    label: '赛博青蓝',
    gradient: 'from-cyan-500 via-sky-500 to-blue-600',
    ring: 'ring-cyan-400/40',
    badgeText: 'AI',
  },
  {
    id: 'aurora',
    label: '极光霓虹',
    gradient: 'from-fuchsia-500 via-pink-500 to-rose-500',
    ring: 'ring-pink-400/40',
    badgeText: 'AI',
  },
  {
    id: 'emerald',
    label: '翡翠矩阵',
    gradient: 'from-emerald-500 via-teal-500 to-cyan-500',
    ring: 'ring-emerald-400/40',
    badgeText: 'AI',
  },
  {
    id: 'amber',
    label: '电光琥珀',
    gradient: 'from-amber-500 via-orange-500 to-rose-500',
    ring: 'ring-amber-400/40',
    badgeText: 'AI',
  },
  {
    id: 'obsidian',
    label: '黑曜星辰',
    gradient: 'from-slate-700 via-zinc-800 to-slate-950',
    ring: 'ring-slate-400/40',
    badgeText: 'AI',
  },
];

export const DEFAULT_AI_IDENTITY: AiIdentityConfig = {
  name: 'Argus AI',
  avatarPreset: 'nebula',
  customAvatarDataUrl: null,
};

const STORAGE_KEY = 'argus-ai-identity-v1';
const CHANGE_EVENT = 'argus:ai-identity-change';

export function loadAiIdentity(): AiIdentityConfig {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_AI_IDENTITY;
    const parsed = JSON.parse(raw) as Partial<AiIdentityConfig>;
    const validPreset = AI_AVATAR_PRESETS.some((p) => p.id === parsed.avatarPreset)
      ? (parsed.avatarPreset as AiAvatarPresetId)
      : DEFAULT_AI_IDENTITY.avatarPreset;
    const name =
      typeof parsed.name === 'string' && parsed.name.trim()
        ? parsed.name.trim().slice(0, 32)
        : DEFAULT_AI_IDENTITY.name;
    const customAvatarDataUrl =
      typeof parsed.customAvatarDataUrl === 'string' &&
      parsed.customAvatarDataUrl.startsWith('data:image/')
        ? parsed.customAvatarDataUrl
        : null;
    return { name, avatarPreset: validPreset, customAvatarDataUrl };
  } catch {
    return DEFAULT_AI_IDENTITY;
  }
}

export function saveAiIdentity(next: AiIdentityConfig): AiIdentityConfig {
  const sanitized: AiIdentityConfig = {
    name: (next.name || '').trim().slice(0, 32) || DEFAULT_AI_IDENTITY.name,
    avatarPreset: AI_AVATAR_PRESETS.some((p) => p.id === next.avatarPreset)
      ? next.avatarPreset
      : DEFAULT_AI_IDENTITY.avatarPreset,
    customAvatarDataUrl:
      typeof next.customAvatarDataUrl === 'string' &&
      next.customAvatarDataUrl.startsWith('data:image/')
        ? next.customAvatarDataUrl
        : null,
  };
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(sanitized));
    window.dispatchEvent(new CustomEvent<AiIdentityConfig>(CHANGE_EVENT, { detail: sanitized }));
  } catch {
    // Ignore quota errors cleanly
  }
  return sanitized;
}

export function getAiAvatarPreset(id: AiAvatarPresetId): AiAvatarPresetMeta {
  return AI_AVATAR_PRESETS.find((p) => p.id === id) ?? AI_AVATAR_PRESETS[0];
}

export function useAiIdentity(): AiIdentityConfig {
  const [identity, setIdentity] = useState<AiIdentityConfig>(() => loadAiIdentity());

  useEffect(() => {
    const onCustom = (ev: Event) => {
      const detail = (ev as CustomEvent<AiIdentityConfig>).detail;
      if (detail) setIdentity(detail);
      else setIdentity(loadAiIdentity());
    };
    const onStorage = (ev: StorageEvent) => {
      if (ev.key === STORAGE_KEY) setIdentity(loadAiIdentity());
    };
    window.addEventListener(CHANGE_EVENT, onCustom);
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener(CHANGE_EVENT, onCustom);
      window.removeEventListener('storage', onStorage);
    };
  }, []);

  return identity;
}

/** Downscale uploaded image to a crisp 128x128 avatar data URL for lightweight storage. */
export function compressAvatarFile(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('读取图片失败'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('图片格式无法解析'));
      img.onload = () => {
        const size = 128;
        const canvas = document.createElement('canvas');
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(String(reader.result));
          return;
        }
        const minSide = Math.min(img.width, img.height);
        const sx = (img.width - minSide) / 2;
        const sy = (img.height - minSide) / 2;
        ctx.drawImage(img, sx, sy, minSide, minSide, 0, 0, size, size);
        resolve(canvas.toDataURL('image/webp', 0.88));
      };
      img.src = String(reader.result);
    };
    reader.readAsDataURL(file);
  });
}
