import React from 'react';
import { LogIn, LogOut, Monitor, Moon, ShieldCheck, Sun } from 'lucide-react';
import type { User } from 'firebase/auth';
import type { DiagnosticsSnapshot, ThemeMode, WorkspaceDocument } from '../types/domino';
import { DOMAIN_LABELS } from '../utils/formatters';

interface SettingsViewProps {
  user: User | null;
  theme: ThemeMode;
  reducedMotion: boolean;
  preferredProviderId: string;
  activeWorkspace: WorkspaceDocument;
  diagnostics: DiagnosticsSnapshot | null;
  onChangeTheme: (mode: ThemeMode) => void;
  onToggleReducedMotion: (val: boolean) => void;
  onChangePreferredProvider: (providerId: string) => void;
  onSignIn: () => void;
  onSignOut: () => void;
}

export const SettingsView: React.FC<SettingsViewProps> = ({
  user,
  theme,
  reducedMotion,
  preferredProviderId,
  activeWorkspace,
  diagnostics,
  onChangeTheme,
  onToggleReducedMotion,
  onChangePreferredProvider,
  onSignIn,
  onSignOut,
}) => {
  const themeOptions: Array<{ id: ThemeMode; label: string; Icon: React.ComponentType<{ className?: string }> }> = [
    { id: 'light', label: 'Light Frosted', Icon: Sun },
    { id: 'dark', label: 'Midnight Dark', Icon: Moon },
    { id: 'system', label: 'System Adaptive', Icon: Monitor },
  ];

  // Normalize select value so explicit pins use 'pin:<id>'
  const normalizedPrefValue =
    !preferredProviderId || preferredProviderId === 'auto'
      ? 'auto'
      : preferredProviderId.startsWith('pin:')
        ? preferredProviderId
        : `pin:${preferredProviderId}`;

  const gatewayOrderLabel =
    diagnostics?.providerOrder.slice(0, 4).join(' → ') || 'groq → openrouter → cloudflare → gemini';

  return (
    <div className="max-w-4xl space-y-6">
      <div>
        <h1 className="font-display text-2xl font-bold text-[var(--domino-text)]">Settings</h1>
        <p className="mt-1 text-sm text-[var(--domino-text-muted)]">
          Configure authentication, visual theme, accessibility preferences, and server-side AI gateway routing.
        </p>
      </div>

      {/* Account & Cloud Persistence */}
      <section className="glass-panel rounded-3xl p-6 space-y-4">
        <h2 className="font-display text-base font-bold text-[var(--domino-text)]">
          Account &amp; Workspace Persistence
        </h2>
        <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
          <div className="space-y-1">
            {user ? (
              <>
                <div className="text-sm font-semibold text-[var(--domino-text)]">
                  {user.displayName || 'Authenticated User'}
                </div>
                <div className="text-xs text-[var(--domino-text-muted)]">
                  {user.email} · {user.emailVerified ? 'Verified · Cloud Firestore enabled' : 'Email verification pending'}
                </div>
              </>
            ) : (
              <>
                <div className="text-sm font-semibold text-[var(--domino-text)]">
                  Not signed in (Isolated Sandbox Session)
                </div>
                <div className="text-xs text-[var(--domino-text-muted)]">
                  Sign in with Google or Email &amp; Password via Firebase Authentication to persist private workspaces.
                </div>
              </>
            )}
          </div>

          {user ? (
            <button
              type="button"
              onClick={onSignOut}
              className="inline-flex shrink-0 items-center gap-2 whitespace-nowrap rounded-xl border border-[var(--domino-border-strong)] bg-[var(--domino-surface-strong)] px-4 py-2 text-xs font-semibold text-[var(--domino-text)] transition hover:border-rose-500/40"
            >
              <LogOut className="h-3.5 w-3.5" />
              <span>Sign Out</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={onSignIn}
              className="inline-flex shrink-0 items-center gap-2 whitespace-nowrap rounded-xl bg-[var(--domino-accent)] px-4 py-2 text-xs font-semibold text-white transition hover:opacity-95"
            >
              <LogIn className="h-3.5 w-3.5" />
              <span>Sign In / Create Account</span>
            </button>
          )}
        </div>
      </section>

      {/* Appearance & Accessibility */}
      <section className="glass-panel rounded-3xl p-6 space-y-5">
        <div>
          <h2 className="font-display text-base font-bold text-[var(--domino-text)]">
            Appearance &amp; Motion
          </h2>
          <p className="mt-0.5 text-xs text-[var(--domino-text-muted)]">
            Persisted immediately in browser storage and synced to your profile when signed in.
          </p>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          {themeOptions.map(({ id, label, Icon }) => (
            <button
              key={id}
              type="button"
              onClick={() => onChangeTheme(id)}
              className={`flex items-center gap-2.5 rounded-2xl px-4 py-3 text-xs font-semibold transition ${
                theme === id
                  ? 'bg-[var(--domino-accent)] text-white shadow-sm'
                  : 'glass-surface-subtle text-[var(--domino-text)] hover:border-[var(--domino-border-strong)]'
              }`}
            >
              <Icon className="h-4 w-4 shrink-0" />
              <span>{label}</span>
            </button>
          ))}
        </div>

        <div className="flex items-center justify-between gap-4 border-t border-[var(--domino-border)] pt-4">
          <div>
            <div className="text-sm font-semibold text-[var(--domino-text)]">Reduced Motion</div>
            <div className="text-xs text-[var(--domino-text-muted)]">
              Disables animated propagation dashes, ambient drift, and spring transitions across DOMINO.
            </div>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={reducedMotion}
            aria-label="Toggle reduced motion"
            onClick={() => onToggleReducedMotion(!reducedMotion)}
            className={`h-6 w-11 rounded-full p-0.5 transition-colors ${
              reducedMotion ? 'bg-[var(--domino-accent)]' : 'bg-slate-300 dark:bg-slate-700'
            }`}
          >
            <span
              className={`block h-5 w-5 rounded-full bg-white shadow-sm transition-transform ${
                reducedMotion ? 'translate-x-5' : 'translate-x-0'
              }`}
            />
          </button>
        </div>
      </section>

      {/* AI Provider Routing Preferences */}
      <section className="glass-panel rounded-3xl p-6 space-y-4">
        <div>
          <h2 className="font-display text-base font-bold text-[var(--domino-text)]">
            AI Provider Routing Preference
          </h2>
          <p className="mt-0.5 text-xs text-[var(--domino-text-muted)]">
            Automatic mode follows the server&apos;s health-aware priority order. You can optionally pin a specific
            configured provider while retaining automatic failover if it fails.
          </p>
        </div>

        <div className="max-w-md space-y-2">
          <label htmlFor="pref-provider" className="block text-xs font-semibold text-[var(--domino-text)]">
            Primary Routing Policy
          </label>
          <select
            id="pref-provider"
            value={normalizedPrefValue}
            onChange={(e) => onChangePreferredProvider(e.target.value)}
            className="w-full rounded-xl border border-[var(--domino-border-strong)] bg-[var(--domino-surface-strong)] px-3.5 py-2.5 text-sm text-[var(--domino-text)]"
          >
            <option value="auto">Automatic (Health-Aware Gateway Priority — Recommended)</option>
            {(diagnostics?.providers ?? [{ id: 'groq', name: 'Groq Cloud', configured: true }]).map((p) => (
              <option key={p.id} value={`pin:${p.id}`}>
                Pin Primary: {p.name} {p.configured ? '(Configured)' : '(Unconfigured)'}
              </option>
            ))}
          </select>
          <div className="flex items-center gap-1.5 text-[11px] text-[var(--domino-text-subtle)]">
            <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-[var(--domino-cyan)]" />
            <span className="font-mono">Active server order: {gatewayOrderLabel}</span>
          </div>
        </div>
      </section>

      {/* Active Workspace Summary */}
      <section className="glass-panel rounded-3xl p-6 space-y-2 text-xs text-[var(--domino-text-muted)]">
        <h2 className="font-display text-base font-bold text-[var(--domino-text)]">Active Workspace Context</h2>
        <div>
          <span className="font-semibold text-[var(--domino-text)]">Workspace:</span> {activeWorkspace.name}
        </div>
        <div>
          <span className="font-semibold text-[var(--domino-text)]">Domain:</span>{' '}
          {DOMAIN_LABELS[activeWorkspace.domain]}
        </div>
        <div>
          <span className="font-semibold text-[var(--domino-text)]">Storage Mode:</span>{' '}
          {activeWorkspace.storageKind === 'firestore'
            ? 'Cloud Firestore (Authenticated Owner-Scoped)'
            : 'In-Memory Demonstration / Sandbox (Isolated from Private Cloud Storage)'}
        </div>
      </section>
    </div>
  );
};
