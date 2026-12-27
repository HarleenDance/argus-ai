import { useCallback, useLayoutEffect, useRef, useState } from 'react';

// Measure the actual editor shell. Zoom, platform navigation and focus mode affect it.
export function useWorkspaceLayout(
  desiredLeft: number, desiredRight: number, dockedAssistant: boolean,
  setDockedAssistant: React.Dispatch<React.SetStateAction<boolean>>,
) {
  const body = useRef<HTMLDivElement>(null);
  const [bounds, setBounds] = useState({ width: 0, height: 0 });
  const [drawer, setDrawer] = useState<'files' | 'assistant' | null>(null);
  const dismiss = useCallback(() => setDrawer(null), []);
  useLayoutEffect(() => {
    const el = body.current;
    if (!el) return;
    const resize = () => setBounds({ width: el.clientWidth, height: el.clientHeight });
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const { width, height } = bounds;
  const floatFiles = width < 690;
  const floatChat = width < 1030;
  useLayoutEffect(() => {
    if ((!floatFiles && drawer === 'files') || (!floatChat && drawer === 'assistant')) dismiss();
  }, [floatFiles, floatChat, drawer, dismiss]);
  useLayoutEffect(() => {
    if (!drawer) return;
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') dismiss(); };
    window.addEventListener('keydown', escape);
    return () => window.removeEventListener('keydown', escape);
  }, [drawer, dismiss]);

  const toggleChat = useCallback(() => {
    if (floatChat) setDrawer(d => d === 'assistant' ? null : 'assistant');
    else setDockedAssistant(v => !v);
  }, [floatChat, setDockedAssistant]);
  const revealChat = useCallback(() => {
    if (floatChat) setDrawer('assistant');
    else setDockedAssistant(true);
  }, [floatChat, setDockedAssistant]);
  const revealFiles = useCallback(() => setDrawer(floatFiles ? 'files' : null), [floatFiles]);

  // Reserve the activity bar, two resize handles and a usable Monaco pane.
  const sideBudget = width - 52 - 438;
  const hasChat = !floatChat && dockedAssistant;
  const left = floatFiles ? Math.min(310, width - 48) :
    Math.max(180, Math.min(desiredLeft, sideBudget - (hasChat ? 340 : 0)));
  const right = floatChat ? Math.min(410, width - 44) : Math.min(desiredRight, sideBudget - left);
  return {
    body, drawer, dismiss, floatFiles, floatChat, left, right, revealFiles, revealChat, toggleChat,
    showFiles: !floatFiles || drawer === 'files',
    showChat: floatChat ? drawer === 'assistant' : dockedAssistant,
    maxTerminal: Math.max(110, Math.floor(height * 0.43)),
  };
}
