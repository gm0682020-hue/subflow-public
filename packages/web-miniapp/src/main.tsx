import { render } from 'preact';
import '@fontsource/vazirmatn/400.css';
import '@fontsource/vazirmatn/500.css';
import '@fontsource/vazirmatn/600.css';
import '@fontsource/vazirmatn/700.css';
import './styles/tokens.css';
import './styles/base.css';
import { miniappApi, setMemoryToken } from './api/client.js';
import { App } from './views/App.js';

interface TgWebApp {
  initData?: string;
  colorScheme?: 'light' | 'dark';
  ready?: () => void;
  expand?: () => void;
  onEvent?: (eventType: string, cb: () => void) => void;
  BackButton?: {
    show?: () => void;
    hide?: () => void;
    onClick?: (cb: () => void) => void;
    offClick?: (cb: () => void) => void;
  };
  HapticFeedback?: {
    impactOccurred?: (style: 'light' | 'medium' | 'heavy') => void;
    notificationOccurred?: (type: 'error' | 'success' | 'warning') => void;
  };
}

declare global {
  interface Window {
    Telegram?: { WebApp?: TgWebApp };
    TelegramWebviewProxy?: { postEvent?: (eventType: string, eventData: string) => void };
  }
}

export function extractInitDataFromLocation(hash: string, search: string): string | null {
  const hashParams = new URLSearchParams(hash.startsWith('#') ? hash.slice(1) : hash);
  const fromHash = hashParams.get('tgWebAppData')?.trim();
  if (fromHash) return fromHash;

  const searchParams = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search);
  const fromSearch = searchParams.get('tgWebAppData')?.trim();
  return fromSearch || null;
}

function detectDarkThemeFromHash(hash: string): boolean {
  try {
    const hashParams = new URLSearchParams(hash.startsWith('#') ? hash.slice(1) : hash);
    const rawTheme = hashParams.get('tgWebAppThemeParams');
    if (!rawTheme) return false;
    const parsed = JSON.parse(rawTheme) as { bg_color?: string };
    const hex = parsed.bg_color?.replace('#', '');
    if (!hex || hex.length !== 6) return false;
    const r = Number.parseInt(hex.slice(0, 2), 16);
    const g = Number.parseInt(hex.slice(2, 4), 16);
    const b = Number.parseInt(hex.slice(4, 6), 16);
    return (0.299 * r + 0.587 * g + 0.114 * b) / 255 < 0.5;
  } catch {
    return false;
  }
}

function notifyHostReady(tg?: TgWebApp): void {
  try {
    tg?.ready?.();
    tg?.expand?.();
    window.TelegramWebviewProxy?.postEvent?.('web_app_ready', '');
    window.TelegramWebviewProxy?.postEvent?.('web_app_expand', '');
    if (window.parent && window.parent !== window) {
      window.parent.postMessage(JSON.stringify({ eventType: 'web_app_ready', eventData: {} }), '*');
      window.parent.postMessage(JSON.stringify({ eventType: 'web_app_expand', eventData: {} }), '*');
    }
  } catch {
    // Ignore bridge notification errors
  }
}

async function bootstrap(): Promise<void> {
  const root = document.getElementById('app');
  const tg = window.Telegram?.WebApp;
  const initData =
    tg?.initData?.trim() || extractInitDataFromLocation(window.location.hash, window.location.search);

  // Zero-leak stealth: remain completely blank if not opened with valid Telegram initData
  if (!root || !initData) {
    return;
  }

  root.innerHTML =
    '<div class="sk-wrap"><div class="sk-bar"></div><div class="sk-card"></div><div class="sk-grid"><div class="sk-btn"></div><div class="sk-btn"></div><div class="sk-btn"></div><div class="sk-btn"></div></div></div>';

  const applyTheme = () => {
    const isDark = tg?.colorScheme === 'dark' || detectDarkThemeFromHash(window.location.hash);
    if (isDark) {
      document.documentElement.dataset.theme = 'dark';
    } else {
      delete document.documentElement.dataset.theme;
    }
  };

  try {
    const payload = await miniappApi.authenticate(initData);
    setMemoryToken(payload.token);
    document.documentElement.dir = 'rtl';
    document.documentElement.lang = 'fa';
    applyTheme();
    tg?.onEvent?.('themeChanged', applyTheme);
    notifyHostReady(tg);
    root.innerHTML = '';
    render(<App initialData={payload} />, root);
  } catch {
    applyTheme();
    notifyHostReady(tg);
    root.innerHTML = '';
    render(
      <main class="shell">
        <section class="card">
          <div class="badge badge-err banner">Unable to connect. Please try again.</div>
          <button type="button" class="btn btn-primary" onClick={() => void bootstrap()}>
            Retry
          </button>
        </section>
      </main>,
      root,
    );
  }
}

void bootstrap();
