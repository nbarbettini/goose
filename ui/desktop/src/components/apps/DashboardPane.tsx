import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { useLocation, useNavigate } from 'react-router';
import { createAppResourceSession } from '../../acp/appResourceSession';
import { defineMessages, useIntl } from '../../i18n';
import type { AppResourcePin } from '../../types/apps';
import McpAppRenderer from '../McpApps/McpAppRenderer';
import { Button } from '../ui/button';

const i18n = defineMessages({
  title: { id: 'dashboard.title', defaultMessage: 'Dashboard' },
  empty: { id: 'dashboard.empty', defaultMessage: 'Open an MCP resource app from Apps.' },
  browse: { id: 'dashboard.browse', defaultMessage: 'Browse Apps' },
  pin: { id: 'dashboard.pin', defaultMessage: 'Pin' },
  unpin: { id: 'dashboard.unpin', defaultMessage: 'Unpin' },
  showPinned: { id: 'dashboard.showPinned', defaultMessage: 'Open pinned app' },
  reconnecting: { id: 'dashboard.reconnecting', defaultMessage: 'Reconnecting to {extension}' },
  retry: { id: 'dashboard.retry', defaultMessage: 'Retry now' },
  saveError: { id: 'dashboard.saveError', defaultMessage: 'Could not save the Dashboard pin.' },
});

const DashboardContext = createContext<{
  app: AppResourcePin | null;
  pin: AppResourcePin | null;
  open: (app: AppResourcePin) => void;
  savePin: (app: AppResourcePin | null) => Promise<void>;
} | null>(null);

export function useDashboard() {
  return useContext(DashboardContext);
}

export function DashboardProvider({ children }: { children: ReactNode }) {
  const [app, setApp] = useState<AppResourcePin | null>(null);
  const [pin, setPin] = useState<AppResourcePin | null>(null);
  const { pathname } = useLocation();
  const restored = useRef(false);
  const navigate = useNavigate();

  useEffect(() => {
    if (restored.current) return;
    let active = true;
    void window.electron.getSetting('pinnedApp').then((saved) => {
      if (!active) return;
      restored.current = true;
      if (!saved?.resourceUri.startsWith('ui://')) return;
      setPin(saved);
      setApp((current) => current ?? saved);
      if (pathname === '/') void navigate('/dashboard', { replace: true });
    });
    return () => {
      active = false;
    };
  }, [navigate, pathname]);

  const open = (next: AppResourcePin) => {
    setApp(next);
    void navigate('/dashboard');
  };
  const savePin = async (next: AppResourcePin | null) => {
    await window.electron.setSetting('pinnedApp', next);
    setPin(next);
  };

  return (
    <DashboardContext.Provider value={{ app, pin, open, savePin }}>
      {children}
    </DashboardContext.Provider>
  );
}

function DashboardApp({ app, visible }: { app: AppResourcePin; visible: boolean }) {
  const intl = useIntl();
  const [reconnecting, setReconnecting] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const session = useRef<ReturnType<typeof createAppResourceSession> | null>(null);

  useEffect(() => {
    return () => {
      void session.current?.close();
      session.current = null;
    };
  }, []);

  const readResource = useCallback(
    async (uri: string) => {
      const runtime = (session.current ??= createAppResourceSession(app.extensionName));
      try {
        const result = await runtime.read(uri);
        if (session.current === runtime) setReconnecting(false);
        return result;
      } catch (error) {
        if (session.current === runtime) setReconnecting(true);
        throw error;
      }
    },
    [app.extensionName]
  );

  const onLoadError = useCallback(() => setLoadFailed(true), []);
  const retry = useCallback(() => {
    setLoadFailed(false);
    setAttempt((current) => current + 1);
  }, []);

  useEffect(() => {
    if (!visible || !loadFailed) return;
    const timer = setTimeout(retry, 5000);
    return () => clearTimeout(timer);
  }, [visible, loadFailed, retry]);

  return (
    <>
      {(reconnecting || loadFailed) && (
        <div role="status" className="flex items-center justify-between px-4 py-2 text-sm">
          {intl.formatMessage(i18n.reconnecting, { extension: app.extensionName })}
          {loadFailed && (
            <Button size="sm" variant="outline" onClick={retry}>
              {intl.formatMessage(i18n.retry)}
            </Button>
          )}
        </div>
      )}
      <div className="min-h-0 flex-1">
        <McpAppRenderer
          key={attempt}
          resourceUri={app.resourceUri}
          extensionName={app.extensionName}
          displayMode="fullscreen"
          resourcePane={{ visible, readResource, onLoadError }}
        />
      </div>
    </>
  );
}

export function DashboardPane({ visible }: { visible: boolean }) {
  const intl = useIntl();
  const dashboard = useDashboard();
  const navigate = useNavigate();
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState(false);
  if (!dashboard) return null;
  const { app, pin, open, savePin } = dashboard;
  const pinned =
    !!app && app.resourceUri === pin?.resourceUri && app.extensionName === pin.extensionName;

  const togglePin = async () => {
    setSaving(true);
    setSaveError(false);
    try {
      await savePin(pinned ? null : app);
    } catch {
      setSaveError(true);
    } finally {
      setSaving(false);
    }
  };

  return (
    <section
      aria-label={intl.formatMessage(i18n.title)}
      hidden={!visible}
      className={visible ? 'flex h-full flex-col pt-12' : 'hidden'}
    >
      <header className="flex items-center gap-2 border-b border-border-primary px-4 py-2">
        <h1 className="flex-1 truncate font-medium">
          {app?.title ?? intl.formatMessage(i18n.title)}
        </h1>
        {pin && !pinned && (
          <Button variant="outline" size="sm" onClick={() => open(pin)}>
            {intl.formatMessage(i18n.showPinned)}
          </Button>
        )}
        {app && (
          <Button variant="outline" size="sm" disabled={saving} onClick={togglePin}>
            {intl.formatMessage(pinned ? i18n.unpin : i18n.pin)}
          </Button>
        )}
      </header>
      {saveError && <p role="alert">{intl.formatMessage(i18n.saveError)}</p>}
      {app ? (
        <DashboardApp
          key={JSON.stringify([app.extensionName, app.resourceUri])}
          app={app}
          visible={visible}
        />
      ) : (
        <div className="space-y-3 p-4">
          <p>{intl.formatMessage(i18n.empty)}</p>
          <Button onClick={() => void navigate('/apps')}>{intl.formatMessage(i18n.browse)}</Button>
        </div>
      )}
    </section>
  );
}
