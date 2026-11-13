import { useEffect, useState } from 'react';
import type { McpAgent, McpStatus } from '../src/types';
import { localeOf, useLanguage, useT } from './i18n';
import type { Translate } from './i18n';
import { Icon, IconButton } from './icons';

const AGENTS: { id: McpAgent; name: string }[] = [
  { id: 'claude', name: 'Claude' },
  { id: 'codex', name: 'Codex' },
  { id: 'antigravity', name: 'Antigravity' },
];
/** Shown until the server has reported its real endpoint. */
const DEFAULT_ENDPOINT = 'http://127.0.0.1:4318/mcp';

/** Short state of the MCP server for the top bar and the dialog. */
export function mcpLabel(status: McpStatus | null, connected: boolean, t: Translate) {
  if (!connected) return t('Nicht verbunden');
  if (!status) return t('Status wird geladen');
  if (!status.running) return t('Gestoppt');
  return status.activeRequests ? t('Aktiv') : t('Bereit');
}

const clock = (seconds: number) =>
  `${Math.floor(seconds / 3600)}:${String(Math.floor(seconds / 60) % 60).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;

interface McpDialogProps {
  status: McpStatus | null;
  /** Whether the editor's event stream to the server is open. */
  connected: boolean;
  busy: boolean;
  error: string;
  onControl(action: 'start' | 'stop'): void;
  onClose(): void;
}

/** MCP panel: server state, one row per agent, start and stop, counters and the endpoint to connect to. */
export function McpDialog({ status, connected, busy, error, onControl, onClose }: McpDialogProps) {
  const t = useT();
  const locale = localeOf(useLanguage());
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  const running = connected && !!status?.running;
  const uptime = status?.startedAt ? Math.max(0, Math.floor((now - Date.parse(status.startedAt)) / 1000)) : 0;
  return <>
    <div className="mcp-heading">
      <span className="document-icon"><Icon name="server" size={22}/></span>
      <div><h2 id="mcp-title">{t('MCP-Server')}</h2><p>{t('Deine Verbindung zum Sound Artist')}</p></div>
      <IconButton icon="close" label={t('MCP-Fenster schließen')} autoFocus onClick={onClose}/>
    </div>
    <div className="mcp-connection">
      <span>{t('Serverstatus')}</span>
      <span className={`connection${running ? '' : ' offline'}`} role="status"><i/>{mcpLabel(status, connected, t)}</span>
    </div>
    <div className="mcp-connection">
      <span>{t('Editor-Verbindung')}</span>
      <span className={`connection${connected ? '' : ' offline'}`}><i/>{connected ? t('Verbunden') : t('Unterbrochen')}</span>
    </div>
    <section className="mcp-agents" aria-label={t('Agenten-Verbindungen')}>
      {AGENTS.map(({ id, name }) => {
        const agent = status?.agents?.[id];
        const live = running && !!agent?.connected;
        const lastSeen = agent?.lastSeenAt
          ? t('Letzter Kontakt: {time}', { time: new Date(agent.lastSeenAt).toLocaleTimeString(locale) })
          : t('Noch kein Kontakt');
        return <div className="mcp-agent" key={id}>
          <div><strong>{name}</strong><small>{lastSeen}</small></div>
          <span className={`connection${live ? '' : ' offline'}`} role="status">
            <i/>{!connected || !agent ? t('Unbekannt') : live ? t('Verbunden') : t('Nicht verbunden')}
          </span>
        </div>;
      })}
    </section>
    {error && <p className="form-error" role="alert">{error}</p>}
    <div className="mcp-actions">
      <button className="button primary" disabled={!connected || !status || status.running || busy} onClick={() => onControl('start')}>
        <Icon name="play" size={15}/>Start
      </button>
      <button className="button mcp-stop" disabled={!connected || !status?.running || busy} onClick={() => onControl('stop')}>
        <Icon name="stop" size={14}/>{t('Stopp')}
      </button>
      {busy && <span role="status">{t('Wird umgeschaltet …')}</span>}
    </div>
    <div className="mcp-stats">
      <div><span>{t('Laufzeit')}</span><strong>{running ? clock(uptime) : '—'}</strong></div>
      <div><span>{t('Aktive Anfragen')}</span><strong>{connected ? status?.activeRequests ?? '—' : '—'}</strong></div>
      <div><span>{t('Anfragen gesamt')}</span><strong>{status?.requests ?? '—'}</strong></div>
      <div><span>{t('Tool-Anfragen')}</span><strong>{status?.toolCalls ?? '—'}</strong></div>
    </div>
    <label className="mcp-endpoint">
      {t('MCP-Endpunkt')}
      <input aria-label={t('MCP-Endpunkt')} readOnly value={status?.endpoint ?? DEFAULT_ENDPOINT} onFocus={event => event.target.select()}/>
    </label>
    <p className="mcp-last-request">
      {t('Letzte Anfrage')} <span>{status?.lastRequestAt ? new Date(status.lastRequestAt).toLocaleString(locale) : t('Noch keine')}</span>
    </p>
    <p className="mcp-note">
      {t('Stopp pausiert neue MCP-Anfragen. Laufende Anfragen werden abgeschlossen. Inaktive Sitzungen enden nach 5 Minuten ohne Kontakt. Zähler seit App-Start.')}
    </p>
  </>;
}
