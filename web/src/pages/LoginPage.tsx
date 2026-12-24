import React, { useState } from 'react';
import { Moon, Sun } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useI18n } from '../i18n';
import { useTheme } from '../context/ThemeContext';
import { ApiClientError } from '../lib/api';
import { cn } from '../lib/cn';
import { Button, FormRow, InlineAlert, Input, Panel } from '../components/ui/Primitives';

const GateMark: React.FC<{ className?: string }> = ({ className }) => (
  <svg viewBox="0 0 28 28" fill="none" className={className} aria-hidden="true">
    <rect
      x="1.5"
      y="1.5"
      width="25"
      height="25"
      rx="5"
      stroke="var(--accent-fg)"
      strokeWidth="1.5"
    />
    <path
      d="M8 20V11.5C8 9.567 9.567 8 11.5 8H16.5C18.433 8 20 9.567 20 11.5V20"
      stroke="var(--accent-fg)"
      strokeWidth="1.8"
      strokeLinecap="round"
    />
    <path
      d="M11.5 20V14C11.5 13.172 12.172 12.5 13 12.5H15C15.828 12.5 16.5 13.172 16.5 14V20"
      stroke="var(--text-secondary)"
      strokeWidth="1.6"
      strokeLinecap="round"
    />
  </svg>
);

export const LoginPage: React.FC = () => {
  const { locale, setLocale, t } = useI18n();
  const { theme, toggleTheme } = useTheme();
  const { login, sessionExpired, clearSessionExpired } = useAuth();

  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!username.trim() || !password) {
      setError(t('auth.invalidCredentials'));
      return;
    }

    setSubmitting(true);
    try {
      await login({ username: username.trim(), password });
    } catch (err) {
      if (err instanceof ApiClientError) {
        if (err.status === 401 || err.code === 'UNAUTHORIZED') {
          setError(t('auth.invalidCredentials'));
        } else if (err.status === 429 || err.code === 'RATE_LIMITED') {
          setError(t('auth.rateLimited'));
        } else {
          setError(err.message);
        }
      } else {
        setError(String(err));
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="flex min-h-screen flex-col bg-[var(--bg-canvas)] text-[var(--text-primary)]">
      {/* Compact top-right utilities */}
      <header className="flex h-12 shrink-0 items-center justify-end gap-2 px-4">
        <button
          type="button"
          onClick={toggleTheme}
          title={theme === 'dark' ? t('theme.switchToLight') : t('theme.switchToDark')}
          className="inline-flex h-7 w-7 items-center justify-center rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--state-hover-bg)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
        >
          {theme === 'dark' ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
        </button>

        <div
          role="group"
          aria-label={t('lang.switch')}
          className="inline-flex h-7 items-center rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-inset)] p-0.5 text-[12px] font-medium"
        >
          <button
            type="button"
            onClick={() => setLocale('zh-CN')}
            className={cn(
              'h-full rounded-[3px] px-2 transition-colors',
              locale === 'zh-CN'
                ? 'bg-[var(--accent)] text-[var(--text-on-accent)]'
                : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]',
            )}
          >
            中
          </button>
          <button
            type="button"
            onClick={() => setLocale('en-US')}
            className={cn(
              'h-full rounded-[3px] px-2 transition-colors',
              locale === 'en-US'
                ? 'bg-[var(--accent)] text-[var(--text-on-accent)]'
                : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]',
            )}
          >
            EN
          </button>
        </div>
      </header>

      {/* Centered auth panel */}
      <main className="flex flex-1 items-center justify-center px-4 pb-12">
        <div className="w-full max-w-[380px] space-y-4">
          <div className="flex items-center gap-2.5">
            <GateMark className="h-7 w-7 shrink-0" />
            <div>
              <h1 className="m-0 whitespace-nowrap text-[16px] font-semibold leading-6 tracking-[-0.01em] text-[var(--text-primary)]">
                {t('app.name')}
              </h1>
              <p className="m-0 text-[12px] leading-4 text-[var(--text-secondary)]">
                {t('app.subtitle')}
              </p>
            </div>
          </div>

          {sessionExpired && (
            <InlineAlert variant="warn" compact onDismiss={clearSessionExpired}>
              {t('auth.sessionExpired')}
            </InlineAlert>
          )}

          <Panel padding="md">
            <form onSubmit={handleSubmit} className="space-y-3.5">
              <div className="border-b border-[var(--border-muted)] pb-2">
                <h2 className="m-0 text-[14px] font-semibold leading-5 text-[var(--text-primary)]">
                  {t('auth.loginTitle')}
                </h2>
              </div>

              {error && (
                <InlineAlert variant="danger" compact>
                  {error}
                </InlineAlert>
              )}

              <FormRow layout="top" label={t('auth.username')} htmlFor="login-username" required>
                <Input
                  id="login-username"
                  autoComplete="username"
                  autoFocus
                  value={username}
                  onChange={(e) => {
                    setUsername(e.target.value);
                    if (error) setError(null);
                  }}
                  placeholder={t('auth.usernamePlaceholder')}
                />
              </FormRow>

              <FormRow layout="top" label={t('auth.password')} htmlFor="login-password" required>
                <Input
                  id="login-password"
                  type="password"
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => {
                    setPassword(e.target.value);
                    if (error) setError(null);
                  }}
                  placeholder={t('auth.passwordPlaceholder')}
                />
              </FormRow>

              <Button
                type="submit"
                variant="primary"
                loading={submitting}
                className="w-full"
              >
                {submitting ? t('auth.signingIn') : t('auth.signIn')}
              </Button>
            </form>
          </Panel>
        </div>
      </main>
    </div>
  );
};
