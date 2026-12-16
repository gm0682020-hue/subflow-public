import { render } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import '@fontsource/vazirmatn/400.css';
import '@fontsource/vazirmatn/500.css';
import '@fontsource/vazirmatn/600.css';
import '@fontsource/vazirmatn/700.css';
import './styles/tokens.css';
import './styles/base.css';
import { adminApi, applyDocumentLocale, setMemoryCsrfToken, type AdminUiCopy } from './api/client.js';
import { AdminApp } from './views/App.js';

function Root() {
  const [state, setState] = useState<'loading' | 'login' | 'totp' | 'ready'>('loading');
  const [admin, setAdmin] = useState<{ id: number; username: string; totpEnabled: boolean } | null>(
    null,
  );
  const [appVersion, setAppVersion] = useState<string>('1.0.0');
  const [uiCopy, setUiCopy] = useState<AdminUiCopy | null>(null);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [challengeToken, setChallengeToken] = useState('');
  const [totpCode, setTotpCode] = useState('');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    try {
      if (window.localStorage.getItem('sf_admin_theme') === 'dark') {
        document.documentElement.dataset.theme = 'dark';
      }
    } catch {
      // Ignore storage errors
    }
    adminApi
      .sessionStatus()
      .then((res) => {
        if (res.authenticated) {
          setMemoryCsrfToken(res.csrfToken);
          setAdmin(res.admin);
          if (res.appVersion) setAppVersion(res.appVersion);
          setUiCopy(res.uiCopy);
          applyDocumentLocale(res.uiCopy.locale);
          document.title = res.uiCopy.panelTitle;
          setState('ready');
        } else {
          document.documentElement.dir = 'ltr';
          document.documentElement.lang = 'en';
          setState('login');
        }
      })
      .catch(() => {
        document.documentElement.dir = 'ltr';
        document.documentElement.lang = 'en';
        setState('login');
      });
  }, []);

  if (state === 'loading') {
    return null;
  }

  if (state === 'totp') {
    return (
      <main class="login-wrap">
        <form
          class="login-card"
          onSubmit={async (e) => {
            e.preventDefault();
            setError(null);
            try {
              const res = await adminApi.loginTotp(challengeToken, totpCode);
              setMemoryCsrfToken(res.csrfToken);
              setAdmin(res.admin);
              if (res.appVersion) setAppVersion(res.appVersion);
              setUiCopy(res.uiCopy);
              applyDocumentLocale(res.uiCopy.locale);
              document.title = res.uiCopy.panelTitle;
              setState('ready');
            } catch {
              setError('Verification failed');
            }
          }}
        >
          <strong class="login-title">Two-step verification</strong>
          {error && <div class="badge badge-err">{error}</div>}
          <input
            id="login-totp"
            name="totp"
            class="input num"
            autocomplete="one-time-code"
            placeholder="6-digit code or recovery code"
            value={totpCode}
            onInput={(e) => setTotpCode((e.target as HTMLInputElement).value)}
            required
          />
          <button type="submit" class="btn btn-primary">
            Verify
          </button>
          <button
            type="button"
            class="btn"
            onClick={() => {
              setChallengeToken('');
              setTotpCode('');
              setError(null);
              setState('login');
            }}
          >
            Back
          </button>
        </form>
      </main>
    );
  }

  if (state === 'login' || !admin || !uiCopy) {
    return (
      <main class="login-wrap">
        <form
          class="login-card"
          onSubmit={async (e) => {
            e.preventDefault();
            setError(null);
            try {
              const res = await adminApi.login(username, password);
              if ('totpRequired' in res && res.totpRequired) {
                setChallengeToken(res.challengeToken);
                setTotpCode('');
                setState('totp');
                return;
              }
              if ('admin' in res) {
                setMemoryCsrfToken(res.csrfToken);
                setAdmin(res.admin);
                if (res.appVersion) setAppVersion(res.appVersion);
                setUiCopy(res.uiCopy);
                applyDocumentLocale(res.uiCopy.locale);
                document.title = res.uiCopy.panelTitle;
                setState('ready');
              }
            } catch {
              setError('Authentication failed');
            }
          }}
        >
          <strong class="login-title">Sign in</strong>
          {error && <div class="badge badge-err">{error}</div>}
          <input
            id="login-username"
            name="username"
            class="input"
            autocomplete="username"
            placeholder="Username"
            value={username}
            onInput={(e) => setUsername((e.target as HTMLInputElement).value)}
            required
          />
          <input
            id="login-password"
            name="password"
            class="input"
            type="password"
            autocomplete="current-password"
            placeholder="Password"
            value={password}
            onInput={(e) => setPassword((e.target as HTMLInputElement).value)}
            required
          />
          <button type="submit" class="btn btn-primary">
            Continue
          </button>
        </form>
      </main>
    );
  }

  return (
    <AdminApp
      initialAdmin={admin}
      appVersion={appVersion}
      uiCopy={uiCopy}
      onRefreshUiCopy={async () => {
        try {
          const res = await adminApi.sessionStatus();
          if (res.authenticated && res.uiCopy) {
            setUiCopy(res.uiCopy);
            applyDocumentLocale(res.uiCopy.locale);
            document.title = res.uiCopy.panelTitle;
            return res.uiCopy;
          }
        } catch {
          // Ignore UI copy refresh error
        }
        return undefined;
      }}
      onLogout={() => {
        setMemoryCsrfToken(null);
        setAdmin(null);
        setUiCopy(null);
        document.documentElement.dir = 'ltr';
        document.documentElement.lang = 'en';
        setState('login');
      }}
    />
  );
}

const rootEl = document.getElementById('app');
if (rootEl) {
  render(<Root />, rootEl);
}
