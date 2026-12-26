const english = localStorage.getItem('argus.locale') === 'en';
document.documentElement.lang = english ? 'en' : 'zh-CN';
export const tr = (zh: string, en: string) => (english ? en : zh);
export function Language() {
  return (
    <button
      type="button"
      className="rounded-lg border border-indigo-300 px-3 py-1.5 text-xs font-semibold text-indigo-600 dark:text-indigo-300"
      onClick={() => {
        if (
          location.pathname === '/studio' &&
          !window.confirm(
            tr(
              '切换语言将重载页面，未保存的草稿会丢失。继续吗？',
              'Changing language reloads this page and discards unsaved drafts. Continue?',
            ),
          )
        )
          return;
        localStorage.setItem('argus.locale', english ? 'zh' : 'en');
        location.reload();
      }}
    >
      {english ? '简体中文' : 'English'}
    </button>
  );
}
