import React from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { RefreshCw } from 'lucide-react';
import { ThemeProvider } from './context/ThemeContext';
import { I18nProvider, useI18n } from './i18n';
import { ToastProvider } from './context/ToastContext';
import { AuthProvider, useAuth } from './context/AuthContext';
import { AppStateProvider } from './context/AppStateContext';
import { Layout } from './components/Layout';
import { Button, InlineAlert, Panel } from './components/ui/Primitives';
import { SetupPage } from './pages/SetupPage';
import { LoginPage } from './pages/LoginPage';
import { OverviewPage } from './pages/OverviewPage';
import { ListenersPage } from './pages/ListenersPage';
import { InsightsPage } from './pages/InsightsPage';
import { NodesPage } from './pages/NodesPage';
import { PlayersPage } from './pages/PlayersPage';
import { MotdPage } from './pages/MotdPage';
import { ConsolePage } from './pages/ConsolePage';
import { ConfigPage } from './pages/ConfigPage';
import { SettingsPage } from './pages/SettingsPage';

const AppGate: React.FC = () => {
  const { t } = useI18n();
  const { loading, bootError, initialized, isAuthenticated, bootstrap } = useAuth();

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[var(--bg-canvas)] text-[13px] text-[var(--text-secondary)]">
        {t('action.loading')}
      </div>
    );
  }

  if (bootError && !initialized) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[var(--bg-canvas)] p-4">
        <Panel padding="md" className="w-full max-w-[440px] space-y-3">
          <InlineAlert variant="danger" title={t('setup.bootError')}>
            {bootError}
          </InlineAlert>
          <div className="flex justify-end">
            <Button variant="primary" size="sm" onClick={() => void bootstrap()}>
              <RefreshCw className="h-3.5 w-3.5" />
              {t('action.refresh')}
            </Button>
          </div>
        </Panel>
      </div>
    );
  }

  if (!initialized) {
    return <SetupPage />;
  }

  if (!isAuthenticated) {
    return <LoginPage />;
  }

  return (
    <AppStateProvider>
      <BrowserRouter>
        <Layout>
          <Routes>
            <Route path="/" element={<OverviewPage />} />
            <Route path="/listeners" element={<ListenersPage />} />
            <Route path="/routing" element={<ListenersPage initialTab="advanced" />} />
            <Route path="/insights" element={<InsightsPage />} />
            <Route path="/nodes" element={<NodesPage />} />
            <Route path="/players" element={<PlayersPage />} />
            <Route path="/motd" element={<MotdPage />} />
            <Route path="/console" element={<ConsolePage />} />
            <Route path="/config" element={<ConfigPage />} />
            <Route path="/settings" element={<SettingsPage />} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </Layout>
      </BrowserRouter>
    </AppStateProvider>
  );
};

export const App: React.FC = () => (
  <ThemeProvider>
    <I18nProvider>
      <ToastProvider>
        <AuthProvider>
          <AppGate />
        </AuthProvider>
      </ToastProvider>
    </I18nProvider>
  </ThemeProvider>
);

export default App;
