import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { onAuthStateChanged, type User } from 'firebase/auth';
import { motion } from 'motion/react';
import {
  Activity,
  BookOpen,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Command,
  ExternalLink,
  FlaskConical,
  FolderGit2,
  FolderKanban,
  GitBranch,
  History,
  LayoutDashboard,
  Loader2,
  LogIn,
  LogOut,
  Menu,
  Moon,
  Settings,
  Sparkles,
  Sun,
  UserCircle2,
  X,
} from 'lucide-react';
import { DominoLogo } from './components/common/DominoLogo';
import { CommandPalette } from './components/ui/CommandPalette';
import { ToastStack, type ToastItem } from './components/ui/ToastStack';
import { createDemoWorkspace } from './data/demoWorkspace';
import { runDeterministicAnalysis } from './engine/graphEngine';
import { auth, setFirestoreConnectionState, signOutUser } from './firebase';
import { workspaceRepository } from './repositories/workspaceRepository';
import { apiClient } from './services/apiClient';
import type {
  AiAnalysisArtifact,
  AnalysisRunRecord,
  AssumptionRecord,
  ConstraintRecord,
  DeterministicAnalysisResult,
  DiagnosticsSnapshot,
  EntityNode,
  EvidenceRecord,
  NavDestination,
  RelationshipEdge,
  Scenario,
  ThemeMode,
  WorkspaceDocument,
  WorkspaceDomain,
} from './types/domino';
import { makeClientId } from './utils/formatters';
import { buildSectionPath, navigateTo, parseLocation, type ParsedRoute } from './utils/router';
import { AnalysisHistoryView } from './views/AnalysisHistoryView';
import { AuthView } from './views/AuthView';
import { DiagnosticsView } from './views/DiagnosticsView';
import { GraphStudioView } from './views/GraphStudioView';
import { IntelligenceCentreView } from './views/IntelligenceCentreView';
import { KnowledgeBaseView } from './views/KnowledgeBaseView';
import { LandingPageView } from './views/LandingPageView';
import { OverviewView } from './views/OverviewView';
import { RepositoryIntelligenceView } from './views/RepositoryIntelligenceView';
import { SettingsView } from './views/SettingsView';
import { SimulationLabView } from './views/SimulationLabView';
import { WorkspacesView } from './views/WorkspacesView';
import type { WorkspaceImportDraft } from './server/repository/workspaceGraphAdapter';
import type { RepositoryAnalysisSnapshot, WorkspaceImportOptions } from './types/repository';

const NAV_ITEMS: Array<{
  id: NavDestination;
  label: string;
  shortLabel: string;
  Icon: React.ComponentType<{ className?: string }>;
}> = [
  { id: 'overview', label: 'Overview', shortLabel: 'Overview', Icon: LayoutDashboard },
  { id: 'workspaces', label: 'Workspaces', shortLabel: 'Workspaces', Icon: FolderKanban },
  { id: 'repositories', label: 'Repository Intelligence', shortLabel: 'Repositories', Icon: FolderGit2 },
  { id: 'graph', label: 'Consequence Graph Studio', shortLabel: 'Graph Studio', Icon: GitBranch },
  { id: 'simulation', label: 'Simulation Laboratory', shortLabel: 'Simulation Lab', Icon: FlaskConical },
  { id: 'knowledge', label: 'Knowledge Base', shortLabel: 'Knowledge Base', Icon: BookOpen },
  { id: 'intelligence', label: 'Intelligence Centre', shortLabel: 'Intelligence', Icon: Sparkles },
  { id: 'history', label: 'Analysis History', shortLabel: 'History', Icon: History },
  { id: 'diagnostics', label: 'System Diagnostics', shortLabel: 'Diagnostics', Icon: Activity },
  { id: 'settings', label: 'Settings', shortLabel: 'Settings', Icon: Settings },
];

function readStoredTheme(): ThemeMode {
  try {
    const raw = localStorage.getItem('domino_theme');
    if (raw === 'light' || raw === 'dark' || raw === 'system') return raw;
  } catch {
    // ignore storage errors
  }
  return 'system';
}

function readStoredReducedMotion(): boolean {
  try {
    return localStorage.getItem('domino_reduced_motion') === 'true';
  } catch {
    return false;
  }
}

export default function App() {
  const [route, setRoute] = useState<ParsedRoute>(() =>
    parseLocation(window.location.pathname, window.location.search)
  );
  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [, setVerificationTick] = useState(0);

  const [workspaces, setWorkspaces] = useState<WorkspaceDocument[]>(() => [createDemoWorkspace()]);
  const [activeWorkspaceId, setActiveWorkspaceId] = useState<string>('demo-saas-architecture');
  const [focusedEntityId, setFocusedEntityId] = useState<string | null>(null);

  // UI Shell state
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [commandOpen, setCommandOpen] = useState(false);
  const [workspaceMenuOpen, setWorkspaceMenuOpen] = useState(false);
  const [profileMenuOpen, setProfileMenuOpen] = useState(false);
  const [theme, setTheme] = useState<ThemeMode>(readStoredTheme);
  const [reducedMotion, setReducedMotion] = useState<boolean>(readStoredReducedMotion);
  const [preferredProviderId, setPreferredProviderId] = useState('auto');

  // Analysis & Persistence Runtime state
  const [activeAnalysisByWs, setActiveAnalysisByWs] = useState<
    Record<string, DeterministicAnalysisResult | null>
  >({});
  const [analysisRunning, setAnalysisRunning] = useState(false);
  const analysisAbortRef = useRef<AbortController | null>(null);
  const [unsavedIds, setUnsavedIds] = useState<Record<string, boolean>>({});
  const [savingWorkspace, setSavingWorkspace] = useState(false);

  // Real Server Diagnostics
  const [diagnostics, setDiagnostics] = useState<DiagnosticsSnapshot | null>(null);
  const [diagLoading, setDiagLoading] = useState(false);

  // Toasts
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  const notify = useCallback(
    (tone: ToastItem['tone'], title: string, description?: string) => {
      const id = makeClientId('toast');
      setToasts((prev) => [...prev.slice(-3), { id, tone, title, description }]);
      setTimeout(() => {
        setToasts((prev) => prev.filter((t) => t.id !== id));
      }, 4500);
    },
    []
  );

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  // History-API navigation synchronization
  useEffect(() => {
    const syncRoute = () => {
      setRoute(parseLocation(window.location.pathname, window.location.search));
      setWorkspaceMenuOpen(false);
      setProfileMenuOpen(false);
      setMobileMenuOpen(false);
    };
    window.addEventListener('popstate', syncRoute);
    window.addEventListener('domino:navigate', syncRoute);
    return () => {
      window.removeEventListener('popstate', syncRoute);
      window.removeEventListener('domino:navigate', syncRoute);
    };
  }, []);

  const handleNavigatePath = useCallback((path: string, opts?: { replace?: boolean }) => {
    navigateTo(path, opts);
  }, []);

  const isDemoSurface = route.surface === 'demo';
  const shellMode: 'app' | 'demo' = isDemoSurface ? 'demo' : 'app';
  const destination: NavDestination =
    route.surface === 'app' || route.surface === 'demo' ? route.nav : 'overview';

  const setDestination = useCallback(
    (next: NavDestination) => {
      handleNavigatePath(buildSectionPath(shellMode, next));
    },
    [handleNavigatePath, shellMode]
  );

  // Theme application (Light / Dark / System) + localStorage persistence
  useEffect(() => {
    try {
      localStorage.setItem('domino_theme', theme);
    } catch {
      // ignore storage errors
    }
    const root = document.documentElement;
    const apply = (isDark: boolean) => {
      root.classList.toggle('dark', isDark);
    };
    if (theme === 'dark') {
      apply(true);
    } else if (theme === 'light') {
      apply(false);
    } else {
      const mq = window.matchMedia('(prefers-color-scheme: dark)');
      apply(mq.matches);
      const handler = (e: MediaQueryListEvent) => apply(e.matches);
      mq.addEventListener('change', handler);
      return () => mq.removeEventListener('change', handler);
    }
  }, [theme]);

  useEffect(() => {
    try {
      localStorage.setItem('domino_reduced_motion', String(reducedMotion));
    } catch {
      // ignore storage errors
    }
    document.documentElement.classList.toggle('reduced-motion', reducedMotion);
  }, [reducedMotion]);

  // Command Palette shortcut (Ctrl/Cmd + K) inside workspace/demo shell
  useEffect(() => {
    if (route.surface !== 'app' && route.surface !== 'demo') return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setCommandOpen((o) => !o);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [route.surface]);

  // Close popovers when clicking outside
  useEffect(() => {
    if (!workspaceMenuOpen && !profileMenuOpen) return;
    const close = () => {
      setWorkspaceMenuOpen(false);
      setProfileMenuOpen(false);
    };
    window.addEventListener('click', close);
    return () => window.removeEventListener('click', close);
  }, [profileMenuOpen, workspaceMenuOpen]);

  // Fetch live server diagnostics when inside workspace/demo shell
  const refreshDiagnostics = useCallback(async () => {
    setDiagLoading(true);
    try {
      const snap = await apiClient.getDiagnostics();
      setDiagnostics(snap);
    } catch {
      setDiagnostics(null);
    } finally {
      setDiagLoading(false);
    }
  }, []);

  useEffect(() => {
    if (route.surface === 'app' || route.surface === 'demo') {
      void refreshDiagnostics();
    }
  }, [refreshDiagnostics, route.surface]);

  // Firebase Auth Readiness Gate (zero flicker)
  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, (firebaseUser) => {
      setUser(firebaseUser);
      setAuthReady(true);
    });
    return unsubscribe;
  }, []);

  const isVerifiedAuthenticated = Boolean(user && user.emailVerified);

  // Route Guards (execute strictly after authReady === true)
  useEffect(() => {
    if (!authReady) return;
    if (route.surface === 'app' && !isVerifiedAuthenticated) {
      const intended = `${window.location.pathname}${window.location.search}`;
      handleNavigatePath(`/login?redirect=${encodeURIComponent(intended)}`, { replace: true });
      return;
    }
    if (
      route.surface === 'auth' &&
      isVerifiedAuthenticated &&
      (route.authMode === 'login' || route.authMode === 'register')
    ) {
      handleNavigatePath(route.redirectTo || '/app/overview', { replace: true });
    }
  }, [authReady, handleNavigatePath, isVerifiedAuthenticated, route]);

  // Load authenticated user's Firestore workspaces & preferences (and safely migrate legacy 'gemini' default)
  useEffect(() => {
    if (!authReady) return;
    if (!isVerifiedAuthenticated || !user) {
      setWorkspaces((prev) => {
        const onlySandbox = prev.filter((w) => w.isDemo || w.storageKind === 'demo_sandbox');
        return onlySandbox.length > 0 ? onlySandbox : [createDemoWorkspace()];
      });
      setFirestoreConnectionState('idle');
      return;
    }

    let cancelled = false;
    setFirestoreConnectionState('checking');
    (async () => {
      try {
        const [cloudWorkspaces, prefs] = await Promise.all([
          workspaceRepository.listWorkspaces(user.uid),
          workspaceRepository.loadUserPreferences(user.uid),
        ]);
        if (cancelled) return;
        setFirestoreConnectionState('connected');

        if (prefs) {
          setTheme(prefs.theme);
          setReducedMotion(prefs.reducedMotion);

          // Safely migrate legacy implicit Phase 01 'gemini' default to 'auto' (Groq-first).
          // Explicit user pins use the 'pin:<providerId>' format and are preserved untouched.
          if (prefs.preferredProvider === 'gemini') {
            setPreferredProviderId('auto');
            void workspaceRepository
              .saveUserPreferences({
                ...prefs,
                preferredProvider: 'auto',
              })
              .catch(() => {});
            notify(
              'info',
              'AI routing updated to Automatic',
              'Migrated legacy default to Automatic gateway priority (Groq first). You can pin a specific provider anytime in Settings.'
            );
          } else {
            setPreferredProviderId(prefs.preferredProvider || 'auto');
          }
        }

        setWorkspaces((prev) => {
          const demo = prev.find((w) => w.isDemo) ?? createDemoWorkspace();
          return [...cloudWorkspaces, demo];
        });
        if (cloudWorkspaces.length > 0 && route.surface !== 'demo') {
          setActiveWorkspaceId(cloudWorkspaces[0].id);
        }
      } catch (err) {
        setFirestoreConnectionState('offline');
        if (!cancelled) {
          notify(
            'error',
            'Could not load Cloud Firestore workspaces',
            err instanceof Error ? err.message.slice(0, 140) : 'Check Firestore connection and rules.'
          );
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [authReady, isVerifiedAuthenticated, notify, route.surface, user]);

  // Enforce Demo Isolation: /demo/* only exposes sandbox/demo workspaces
  const visibleWorkspaces = useMemo(() => {
    if (isDemoSurface) {
      const sandboxes = workspaces.filter((w) => w.isDemo || w.storageKind === 'demo_sandbox');
      return sandboxes.length > 0 ? sandboxes : [createDemoWorkspace()];
    }
    return workspaces;
  }, [isDemoSurface, workspaces]);

  const activeWorkspace = useMemo(
    () => visibleWorkspaces.find((w) => w.id === activeWorkspaceId) ?? visibleWorkspaces[0],
    [activeWorkspaceId, visibleWorkspaces]
  );

  const updateActiveWorkspaceState = useCallback(
    (updater: (ws: WorkspaceDocument) => WorkspaceDocument, markDirty = true) => {
      setWorkspaces((prev) =>
        prev.map((ws) => (ws.id === activeWorkspace.id ? updater(ws) : ws))
      );
      if (markDirty && activeWorkspace.storageKind === 'firestore') {
        setUnsavedIds((prev) => ({ ...prev, [activeWorkspace.id]: true }));
      }
    },
    [activeWorkspace.id, activeWorkspace.storageKind]
  );

  const actorLabel = isDemoSurface
    ? 'Demo Sandbox Visitor'
    : user?.displayName || user?.email || 'Sandbox User';

  const appendAudit = useCallback(
    (
      action: string,
      targetType: WorkspaceDocument['auditEvents'][number]['targetType'],
      targetLabel: string
    ) => {
      const event = {
        id: makeClientId('aud'),
        action,
        actor: actorLabel,
        targetType,
        targetLabel,
        timestamp: new Date().toISOString(),
      };
      updateActiveWorkspaceState(
        (ws) => ({
          ...ws,
          auditEvents: [event, ...ws.auditEvents].slice(0, 50),
        }),
        false
      );
      if (!isDemoSurface && isVerifiedAuthenticated && user && activeWorkspace.storageKind === 'firestore') {
        void workspaceRepository
          .appendAuditEvent(activeWorkspace.id, user.uid, event)
          .catch(() => {});
      }
    },
    [
      activeWorkspace.id,
      activeWorkspace.storageKind,
      actorLabel,
      isDemoSurface,
      isVerifiedAuthenticated,
      updateActiveWorkspaceState,
      user,
    ]
  );

  const handleSignOut = async () => {
    try {
      await signOutUser();
      setWorkspaces([createDemoWorkspace()]);
      setActiveWorkspaceId('demo-saas-architecture');
      setUnsavedIds({});
      setActiveAnalysisByWs({});
      setPreferredProviderId('auto');
      setFirestoreConnectionState('idle');
      handleNavigatePath('/', { replace: true });
      notify('info', 'Signed out', 'Your private session has been cleared cleanly.');
    } catch (err) {
      notify('error', 'Sign-out failed', err instanceof Error ? err.message : String(err));
    }
  };

  const handleCreateWorkspace = async (input: {
    name: string;
    description: string;
    domain: WorkspaceDomain;
  }) => {
    if (!isDemoSurface && isVerifiedAuthenticated && user) {
      const created = await workspaceRepository.createWorkspace({
        ownerId: user.uid,
        name: input.name,
        description: input.description,
        domain: input.domain,
        actorLabel,
      });
      setFirestoreConnectionState('connected');
      setWorkspaces((prev) => [created, ...prev]);
      setActiveWorkspaceId(created.id);
      setDestination('graph');
      notify('success', 'Cloud Workspace created', `"${created.name}" persisted in Cloud Firestore.`);
    } else {
      const now = new Date().toISOString();
      const sandboxWs: WorkspaceDocument = {
        id: makeClientId('sandbox'),
        ownerId: 'sandbox',
        name: input.name,
        description: input.description,
        domain: input.domain,
        isDemo: false,
        storageKind: 'demo_sandbox',
        archived: false,
        graphVersion: 1,
        entities: [],
        relationships: [],
        evidence: [],
        assumptions: [],
        constraints: [],
        scenarios: [],
        analysisRuns: [],
        auditEvents: [
          {
            id: makeClientId('aud'),
            action: 'Created in-memory sandbox workspace',
            actor: actorLabel,
            targetType: 'workspace',
            targetLabel: input.name,
            timestamp: now,
          },
        ],
        createdAt: now,
        updatedAt: now,
      };
      setWorkspaces((prev) => [sandboxWs, ...prev]);
      setActiveWorkspaceId(sandboxWs.id);
      setDestination('graph');
      notify(
        'info',
        'Session Sandbox created',
        'In-memory only. Sign in to persist workspaces to Cloud Firestore.'
      );
    }
  };

  const handleImportRepositoryToWorkspace = async (params: {
    snapshot: RepositoryAnalysisSnapshot;
    options: WorkspaceImportOptions;
    draft: WorkspaceImportDraft;
  }): Promise<string> => {
    const { snapshot, options, draft } = params;
    const now = new Date().toISOString();

    if (options.targetMode === 'existing_workspace' && options.targetWorkspaceId) {
      const target = workspaces.find((w) => w.id === options.targetWorkspaceId);
      if (!target) throw new Error('Selected destination workspace was not found.');

      const merged: WorkspaceDocument = {
        ...target,
        entities: [...target.entities, ...draft.entities],
        relationships: [...target.relationships, ...draft.relationships],
        evidence: [...target.evidence, ...draft.evidence],
        assumptions: [...target.assumptions, ...draft.assumptions],
        auditEvents: [
          {
            id: makeClientId('aud'),
            action: `Imported ${draft.entities.length} entities & ${draft.relationships.length} dependencies from ${snapshot.repository.fullName}@${snapshot.commitSha.slice(0, 7)}`,
            actor: actorLabel,
            targetType: 'workspace' as const,
            targetLabel: target.name,
            timestamp: now,
          },
          ...target.auditEvents,
        ].slice(0, 50),
        updatedAt: now,
      };

      if (!isDemoSurface && isVerifiedAuthenticated && user && target.storageKind === 'firestore') {
        const nextVersion = await workspaceRepository.saveGraphSnapshot(merged, user.uid);
        merged.graphVersion = nextVersion;
      }

      setWorkspaces((prev) => prev.map((w) => (w.id === merged.id ? merged : w)));
      setActiveWorkspaceId(merged.id);
      setDestination('graph');
      notify(
        'success',
        'Repository dependencies merged',
        `Added ${draft.entities.length} entities & ${draft.relationships.length} edges to "${merged.name}".`
      );
      return merged.id;
    }

    const wsName =
      options.newWorkspaceName?.trim() || `${snapshot.repository.fullName} (${snapshot.branch})`;
    const wsDescription = `Static JS/TS dependency graph imported from ${snapshot.repository.fullName}@${snapshot.commitSha.slice(0, 7)} (${snapshot.branch}). Criticality unreviewed; static reachability only.`;

    if (!isDemoSurface && isVerifiedAuthenticated && user) {
      const created = await workspaceRepository.createWorkspace({
        ownerId: user.uid,
        name: wsName,
        description: wsDescription,
        domain: 'software_infrastructure',
        actorLabel,
      });
      const populated: WorkspaceDocument = {
        ...created,
        entities: draft.entities,
        relationships: draft.relationships,
        evidence: draft.evidence,
        assumptions: draft.assumptions,
        updatedAt: now,
      };
      const nextVersion = await workspaceRepository.saveGraphSnapshot(populated, user.uid);
      populated.graphVersion = nextVersion;
      setWorkspaces((prev) => [populated, ...prev]);
      setActiveWorkspaceId(populated.id);
      setDestination('graph');
      notify(
        'success',
        'Repository workspace created',
        `Imported ${draft.entities.length} entities into Cloud Firestore workspace "${populated.name}".`
      );
      return populated.id;
    }

    const sandboxWs: WorkspaceDocument = {
      id: makeClientId('repo_ws'),
      ownerId: 'sandbox',
      name: wsName,
      description: wsDescription,
      domain: 'software_infrastructure',
      isDemo: false,
      storageKind: 'demo_sandbox',
      archived: false,
      graphVersion: 1,
      entities: draft.entities,
      relationships: draft.relationships,
      evidence: draft.evidence,
      assumptions: draft.assumptions,
      constraints: [],
      scenarios: [],
      analysisRuns: [],
      auditEvents: [
        {
          id: makeClientId('aud'),
          action: `Imported ${draft.entities.length} entities & ${draft.relationships.length} dependencies from ${snapshot.repository.fullName}@${snapshot.commitSha.slice(0, 7)}`,
          actor: actorLabel,
          targetType: 'workspace',
          targetLabel: wsName,
          timestamp: now,
        },
      ],
      createdAt: now,
      updatedAt: now,
    };
    setWorkspaces((prev) => [sandboxWs, ...prev]);
    setActiveWorkspaceId(sandboxWs.id);
    setDestination('graph');
    notify(
      'success',
      'Repository imported to Graph Studio',
      `Created Demo Sandbox workspace "${sandboxWs.name}" with ${draft.entities.length} entities.`
    );
    return sandboxWs.id;
  };

  const handleRenameWorkspace = async (
    id: string,
    name: string,
    description: string,
    domain: WorkspaceDomain
  ) => {
    const target = workspaces.find((w) => w.id === id);
    if (!target) return;
    if (!isDemoSurface && isVerifiedAuthenticated && user && target.storageKind === 'firestore') {
      await workspaceRepository.updateWorkspaceMetadata(id, user.uid, { name, description, domain });
    }
    setWorkspaces((prev) =>
      prev.map((w) =>
        w.id === id ? { ...w, name, description, domain, updatedAt: new Date().toISOString() } : w
      )
    );
    notify('success', 'Workspace updated', `Saved changes to "${name}".`);
  };

  const handleToggleArchive = async (id: string, archived: boolean) => {
    const target = workspaces.find((w) => w.id === id);
    if (!target) return;
    if (!isDemoSurface && isVerifiedAuthenticated && user && target.storageKind === 'firestore') {
      await workspaceRepository.updateWorkspaceMetadata(id, user.uid, { archived });
    }
    setWorkspaces((prev) =>
      prev.map((w) => (w.id === id ? { ...w, archived, updatedAt: new Date().toISOString() } : w))
    );
    notify('info', archived ? 'Workspace archived' : 'Workspace restored', target.name);
  };

  const handleSaveWorkspaceSnapshot = async () => {
    if (isDemoSurface || !isVerifiedAuthenticated || !user || activeWorkspace.storageKind !== 'firestore') {
      notify(
        'info',
        'Sandbox Mode',
        'Demo workspaces stay in memory. Sign in to create and save persistent Cloud Firestore workspaces.'
      );
      return;
    }
    setSavingWorkspace(true);
    try {
      const nextVersion = await workspaceRepository.saveGraphSnapshot(activeWorkspace, user.uid);
      setFirestoreConnectionState('connected');
      updateActiveWorkspaceState(
        (ws) => ({ ...ws, graphVersion: nextVersion, updatedAt: new Date().toISOString() }),
        false
      );
      setUnsavedIds((prev) => ({ ...prev, [activeWorkspace.id]: false }));
      notify('success', 'Graph snapshot saved', `Persisted Graph v${nextVersion} to Cloud Firestore.`);
    } catch (err) {
      notify(
        'error',
        'Failed to save workspace',
        err instanceof Error ? err.message.slice(0, 140) : String(err)
      );
    } finally {
      setSavingWorkspace(false);
    }
  };

  const handleUpdateGraph = useCallback(
    (entities: EntityNode[], relationships: RelationshipEdge[], auditAction?: string) => {
      updateActiveWorkspaceState((ws) => ({
        ...ws,
        entities,
        relationships,
        updatedAt: new Date().toISOString(),
      }));
      if (auditAction) {
        appendAudit(auditAction, 'entity', activeWorkspace.name);
      }
    },
    [activeWorkspace.name, appendAudit, updateActiveWorkspaceState]
  );

  const handleRunPropagation = useCallback(
    async (params: {
      decisionTitle: string;
      changedEntityIds: string[];
      traversalMode: 'bfs' | 'dfs';
      maxDepth: number;
    }) => {
      if (analysisAbortRef.current) {
        analysisAbortRef.current.abort();
      }
      const controller = new AbortController();
      analysisAbortRef.current = controller;
      setAnalysisRunning(true);

      let result: DeterministicAnalysisResult;
      try {
        const res = await apiClient.runDeterministicAnalysis(
          {
            ...params,
            entities: activeWorkspace.entities,
            relationships: activeWorkspace.relationships,
            evidence: activeWorkspace.evidence,
            assumptions: activeWorkspace.assumptions,
            constraints: activeWorkspace.constraints,
          },
          controller.signal
        );
        result = res.result;
      } catch (err) {
        if ((err as Error)?.name === 'AbortError') {
          setAnalysisRunning(false);
          notify('info', 'Analysis cancelled');
          return;
        }
        result = runDeterministicAnalysis(
          {
            entities: activeWorkspace.entities,
            relationships: activeWorkspace.relationships,
            evidence: activeWorkspace.evidence,
            assumptions: activeWorkspace.assumptions,
            constraints: activeWorkspace.constraints,
          },
          params
        );
      } finally {
        setAnalysisRunning(false);
        analysisAbortRef.current = null;
      }

      setActiveAnalysisByWs((prev) => ({ ...prev, [activeWorkspace.id]: result }));

      const runRecord: AnalysisRunRecord = {
        id: result.runId,
        workspaceId: activeWorkspace.id,
        scenarioName: params.decisionTitle,
        graphVersion: activeWorkspace.graphVersion,
        status: result.aborted ? 'cancelled' : 'completed',
        deterministicResult: result,
        createdAt: result.executedAt,
      };

      updateActiveWorkspaceState(
        (ws) => ({
          ...ws,
          analysisRuns: [runRecord, ...ws.analysisRuns].slice(0, 30),
        }),
        false
      );

      if (!isDemoSurface && isVerifiedAuthenticated && user && activeWorkspace.storageKind === 'firestore') {
        void workspaceRepository
          .saveAnalysisRun(activeWorkspace.id, user.uid, runRecord)
          .catch(() => {});
      }

      appendAudit(`Ran deterministic analysis: ${params.decisionTitle}`, 'analysis', result.runId);
      void refreshDiagnostics();

      notify(
        'success',
        'Impact propagation computed',
        `${result.directlyAffected.length} direct and ${result.indirectlyAffected.length} indirect entities affected in ${result.executionDurationMs} ms.`
      );
    },
    [
      activeWorkspace,
      appendAudit,
      isDemoSurface,
      isVerifiedAuthenticated,
      notify,
      refreshDiagnostics,
      updateActiveWorkspaceState,
      user,
    ]
  );

  const handleCancelAnalysis = () => {
    analysisAbortRef.current?.abort();
  };

  const handleRunDemoAuthAnalysis = () => {
    const authNode =
      activeWorkspace.entities.find((e) => e.id === 'ent-auth-provider') ??
      activeWorkspace.entities[0];
    if (!authNode) return;
    setDestination('graph');
    void handleRunPropagation({
      decisionTitle:
        authNode.id === 'ent-auth-provider'
          ? 'What happens if the authentication provider becomes unavailable?'
          : `Impact of changing ${authNode.name}`,
      changedEntityIds: [authNode.id],
      traversalMode: 'bfs',
      maxDepth: 5,
    });
  };

  const handleSaveScenarios = (scenarios: Scenario[], auditAction: string) => {
    updateActiveWorkspaceState((ws) => ({
      ...ws,
      scenarios,
      updatedAt: new Date().toISOString(),
    }));
    appendAudit(auditAction, 'scenario', activeWorkspace.name);
  };

  const handleUpdateKnowledge = (
    patch: {
      evidence?: EvidenceRecord[];
      assumptions?: AssumptionRecord[];
      constraints?: ConstraintRecord[];
    },
    auditAction: string
  ) => {
    updateActiveWorkspaceState((ws) => ({
      ...ws,
      evidence: patch.evidence ?? ws.evidence,
      assumptions: patch.assumptions ?? ws.assumptions,
      constraints: patch.constraints ?? ws.constraints,
      updatedAt: new Date().toISOString(),
    }));
    appendAudit(auditAction, 'workspace', activeWorkspace.name);
  };

  const handleAcceptProposedGraphItems = (
    newEntities: EntityNode[],
    newRelationships: RelationshipEdge[],
    auditAction: string
  ) => {
    updateActiveWorkspaceState((ws) => ({
      ...ws,
      entities: [...ws.entities, ...newEntities],
      relationships: [...ws.relationships, ...newRelationships],
      updatedAt: new Date().toISOString(),
    }));
    appendAudit(auditAction, 'ai_review', activeWorkspace.name);
  };

  const handleAttachAiArtifact = (artifact: AiAnalysisArtifact) => {
    updateActiveWorkspaceState(
      (ws) => {
        if (ws.analysisRuns.length === 0) return ws;
        const [latest, ...rest] = ws.analysisRuns;
        return {
          ...ws,
          analysisRuns: [{ ...latest, aiArtifact: artifact }, ...rest],
        };
      },
      false
    );
  };

  const persistUserPrefs = useCallback(
    (next: { theme: ThemeMode; reducedMotion: boolean; preferredProvider: string }) => {
      if (!isVerifiedAuthenticated || !user) return;
      void workspaceRepository
        .saveUserPreferences({
          ownerId: user.uid,
          displayName: user.displayName || 'User',
          theme: next.theme,
          preferredProvider: next.preferredProvider,
          reducedMotion: next.reducedMotion,
        })
        .catch(() => {});
    },
    [isVerifiedAuthenticated, user]
  );

  const handleChangeTheme = (mode: ThemeMode) => {
    setTheme(mode);
    persistUserPrefs({ theme: mode, reducedMotion, preferredProvider: preferredProviderId });
  };

  const handleToggleThemeQuick = () => {
    const currentlyDark = document.documentElement.classList.contains('dark');
    handleChangeTheme(currentlyDark ? 'light' : 'dark');
  };

  const handleToggleReducedMotion = (val: boolean) => {
    setReducedMotion(val);
    persistUserPrefs({ theme, reducedMotion: val, preferredProvider: preferredProviderId });
  };

  const handleChangePreferredProvider = (providerId: string) => {
    setPreferredProviderId(providerId);
    persistUserPrefs({ theme, reducedMotion, preferredProvider: providerId });
  };

  // ---------------------------------------------------------------------------
  // 1. PUBLIC LANDING PAGE (/)
  // ---------------------------------------------------------------------------
  if (route.surface === 'landing') {
    return (
      <>
        <LandingPageView
          isAuthenticated={isVerifiedAuthenticated}
          userEmail={user?.email}
          theme={theme}
          onToggleTheme={handleToggleThemeQuick}
          onNavigate={(path) => handleNavigatePath(path)}
        />
        <ToastStack toasts={toasts} onDismiss={dismissToast} />
      </>
    );
  }

  // ---------------------------------------------------------------------------
  // 2. ZERO-FLICKER AUTH READINESS GATE FOR /app/* AND /login|/register
  // ---------------------------------------------------------------------------
  if (!authReady && (route.surface === 'app' || route.surface === 'auth')) {
    return (
      <div className="domino-ambient-bg flex min-h-screen items-center justify-center p-6 text-[var(--domino-text)]">
        <div className="glass-panel flex flex-col items-center gap-3 rounded-3xl px-8 py-7 text-center">
          <DominoLogo size="md" />
          <div className="flex items-center gap-2 text-xs font-medium text-[var(--domino-text-muted)]">
            <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--domino-accent)]" />
            <span>Verifying session state...</span>
          </div>
        </div>
      </div>
    );
  }

  // ---------------------------------------------------------------------------
  // 3. STANDALONE AUTH FLOW (/login, /register, /forgot-password)
  // ---------------------------------------------------------------------------
  if (route.surface === 'auth') {
    return (
      <>
        <AuthView
          mode={route.authMode}
          redirectTo={route.redirectTo}
          currentUser={user}
          theme={theme}
          onToggleTheme={handleToggleThemeQuick}
          onNavigate={handleNavigatePath}
          onVerificationRefresh={() => setVerificationTick((v) => v + 1)}
        />
        <ToastStack toasts={toasts} onDismiss={dismissToast} />
      </>
    );
  }

  // Protected /app/* guard fallback while replaceState settles
  if (route.surface === 'app' && !isVerifiedAuthenticated) {
    return null;
  }

  // ---------------------------------------------------------------------------
  // 4. APPLICATION WORKSPACE SHELL (/app/* or isolated /demo/*)
  // ---------------------------------------------------------------------------
  const currentNavMeta = NAV_ITEMS.find((n) => n.id === destination) ?? NAV_ITEMS[0];
  const activeAnalysis = activeAnalysisByWs[activeWorkspace.id] ?? null;

  return (
    <div className="domino-ambient-bg flex min-h-screen text-[var(--domino-text)]">
      {/* Desktop Layered OS Frosted Sidebar */}
      <aside
        aria-label="Primary workspace navigation"
        className={`sticky top-0 z-30 hidden h-screen shrink-0 flex-col border-r border-[var(--domino-border)] glass-panel transition-[width] duration-200 lg:flex ${
          sidebarCollapsed ? 'w-[76px]' : 'w-[258px]'
        }`}
      >
        <div className="flex h-16 items-center justify-between border-b border-[var(--domino-border)] px-3.5">
          <button
            type="button"
            onClick={() => handleNavigatePath('/')}
            title="Return to DOMINO landing page"
            className="min-w-0 text-left"
          >
            <DominoLogo size="sm" compact={sidebarCollapsed} />
          </button>
          <button
            type="button"
            onClick={() => setSidebarCollapsed((c) => !c)}
            aria-label={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            className="rounded-xl p-1.5 text-[var(--domino-text-subtle)] transition hover:bg-[var(--domino-surface-subtle)] hover:text-[var(--domino-text)]"
          >
            {sidebarCollapsed ? <ChevronRight className="h-4 w-4" /> : <ChevronLeft className="h-4 w-4" />}
          </button>
        </div>

        <nav className="domino-scroll flex-1 space-y-1 overflow-y-auto p-3">
          {NAV_ITEMS.map(({ id, label, shortLabel, Icon }) => {
            const active = destination === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => setDestination(id)}
                title={sidebarCollapsed ? label : undefined}
                aria-current={active ? 'page' : undefined}
                className={`flex w-full items-center gap-3 whitespace-nowrap rounded-xl px-3 py-2.5 text-sm font-medium transition ${
                  active
                    ? 'bg-[var(--domino-accent)] text-white shadow-sm'
                    : 'text-[var(--domino-text-muted)] hover:bg-[var(--domino-surface-subtle)] hover:text-[var(--domino-text)]'
                }`}
              >
                <Icon className="h-4 w-4 shrink-0" />
                {!sidebarCollapsed && <span className="truncate">{shortLabel}</span>}
              </button>
            );
          })}
        </nav>

        <div className="border-t border-[var(--domino-border)] p-3">
          {!sidebarCollapsed && (
            <div className="glass-surface-subtle rounded-xl px-3 py-2 text-[11px] text-[var(--domino-text-muted)]">
              <div className="font-semibold text-[var(--domino-text)]">
                {isDemoSurface
                  ? 'Isolated Demo Sandbox'
                  : activeWorkspace.storageKind === 'firestore'
                    ? 'Cloud Firestore Sync'
                    : 'Session Sandbox'}
              </div>
              <div className="mt-0.5 truncate font-mono text-[10px] text-[var(--domino-text-subtle)]">
                Graph v{activeWorkspace.graphVersion} · {activeWorkspace.entities.length} entities
              </div>
            </div>
          )}
        </div>
      </aside>

      {/* Mobile Navigation Drawer */}
      {mobileMenuOpen && (
        <div
          className="glass-overlay fixed inset-0 z-50 lg:hidden"
          onClick={() => setMobileMenuOpen(false)}
        >
          <aside
            className="glass-modal flex h-full w-72 max-w-[85vw] flex-col p-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-[var(--domino-border)] pb-4">
              <button type="button" onClick={() => handleNavigatePath('/')} className="text-left">
                <DominoLogo size="sm" />
              </button>
              <button
                type="button"
                onClick={() => setMobileMenuOpen(false)}
                aria-label="Close navigation menu"
                className="rounded-lg p-1.5 text-[var(--domino-text-subtle)]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <nav className="domino-scroll flex-1 space-y-1 overflow-y-auto py-3">
              {NAV_ITEMS.map(({ id, label, Icon }) => {
                const active = destination === id;
                return (
                  <button
                    key={id}
                    type="button"
                    onClick={() => {
                      setDestination(id);
                      setMobileMenuOpen(false);
                    }}
                    className={`flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-medium ${
                      active
                        ? 'bg-[var(--domino-accent)] text-white'
                        : 'text-[var(--domino-text-muted)] hover:bg-[var(--domino-surface-subtle)]'
                    }`}
                  >
                    <Icon className="h-4 w-4 shrink-0" />
                    <span className="truncate">{label}</span>
                  </button>
                );
              })}
            </nav>

            <div className="border-t border-[var(--domino-border)] pt-3 text-xs">
              <button
                type="button"
                onClick={() => handleNavigatePath('/')}
                className="flex w-full items-center justify-between rounded-xl px-3 py-2 text-[var(--domino-text-muted)] hover:bg-[var(--domino-surface-subtle)]"
              >
                <span>Product Landing Page</span>
                <ExternalLink className="h-3.5 w-3.5" />
              </button>
            </div>
          </aside>
        </div>
      )}

      {/* Main Content Shell */}
      <div className="flex min-w-0 flex-1 flex-col">
        {/* Contextual Frosted OS Top Bar */}
        <header className="glass-nav sticky top-0 z-20 flex h-14 items-center justify-between gap-3 border-b border-[var(--domino-border)] px-4 lg:h-16 lg:px-6">
          <div className="flex min-w-0 items-center gap-2.5">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              aria-label="Open navigation menu"
              className="rounded-xl p-2 text-[var(--domino-text-muted)] hover:bg-[var(--domino-surface-subtle)] lg:hidden"
            >
              <Menu className="h-5 w-5" />
            </button>

            {/* Workspace Selector Dropdown + Breadcrumb */}
            <div className="relative flex min-w-0 items-center gap-2 text-sm">
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setWorkspaceMenuOpen((o) => !o);
                  setProfileMenuOpen(false);
                }}
                aria-expanded={workspaceMenuOpen}
                aria-haspopup="listbox"
                className="inline-flex max-w-[160px] items-center gap-1.5 rounded-xl border border-[var(--domino-border)] bg-[var(--domino-surface-subtle)] px-2.5 py-1.5 text-xs font-semibold text-[var(--domino-text)] transition hover:border-[var(--domino-border-strong)] sm:max-w-[240px]"
              >
                <span className="truncate">{activeWorkspace.name}</span>
                <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[var(--domino-text-subtle)]" />
              </button>

              {workspaceMenuOpen && (
                <div
                  role="listbox"
                  onClick={(e) => e.stopPropagation()}
                  className="glass-modal absolute left-0 top-11 z-40 w-72 rounded-2xl p-2"
                >
                  <div className="px-2.5 py-1.5 text-[10px] font-semibold uppercase tracking-[0.12em] text-[var(--domino-text-subtle)]">
                    {isDemoSurface ? 'Demo Sandbox Workspaces' : 'Your Workspaces'}
                  </div>
                  <div className="domino-scroll max-h-60 space-y-1 overflow-y-auto">
                    {visibleWorkspaces.map((ws) => {
                      const selected = ws.id === activeWorkspace.id;
                      return (
                        <button
                          key={ws.id}
                          type="button"
                          onClick={() => {
                            setActiveWorkspaceId(ws.id);
                            setWorkspaceMenuOpen(false);
                          }}
                          className={`flex w-full items-center justify-between gap-2 rounded-xl px-2.5 py-2 text-left text-xs transition ${
                            selected
                              ? 'bg-[var(--domino-accent-soft)] font-semibold text-[var(--domino-accent)]'
                              : 'text-[var(--domino-text)] hover:bg-[var(--domino-surface-subtle)]'
                          }`}
                        >
                          <div className="min-w-0">
                            <div className="truncate">{ws.name}</div>
                            <div className="text-[10px] text-[var(--domino-text-subtle)]">
                              {ws.storageKind === 'firestore' ? 'Cloud Firestore' : 'In-Memory Sandbox'} ·{' '}
                              {ws.entities.length} entities
                            </div>
                          </div>
                          {selected && <Check className="h-3.5 w-3.5 shrink-0" />}
                        </button>
                      );
                    })}
                  </div>
                  <div className="mt-1.5 border-t border-[var(--domino-border)] pt-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        setWorkspaceMenuOpen(false);
                        setDestination('workspaces');
                      }}
                      className="w-full rounded-xl px-2.5 py-1.5 text-left text-xs font-semibold text-[var(--domino-accent)] hover:bg-[var(--domino-surface-subtle)]"
                    >
                      Manage workspaces →
                    </button>
                  </div>
                </div>
              )}

              <span className="hidden shrink-0 text-[var(--domino-text-subtle)] sm:inline" aria-hidden="true">
                /
              </span>
              <span className="hidden shrink-0 whitespace-nowrap text-xs font-semibold text-[var(--domino-text)] sm:inline sm:text-sm">
                {currentNavMeta.shortLabel}
              </span>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              onClick={() => setCommandOpen(true)}
              aria-label="Open command palette"
              className="hidden items-center gap-2 whitespace-nowrap rounded-xl border border-[var(--domino-border)] bg-[var(--domino-surface-subtle)] px-3 py-1.5 text-xs text-[var(--domino-text-muted)] transition hover:border-[var(--domino-border-strong)] hover:text-[var(--domino-text)] sm:inline-flex"
            >
              <Command className="h-3.5 w-3.5" />
              <span>Command</span>
              <span className="font-mono text-[10px] text-[var(--domino-text-subtle)]">⌘K</span>
            </button>

            <button
              type="button"
              onClick={handleToggleThemeQuick}
              aria-label="Toggle color theme"
              className="inline-flex h-9 w-9 items-center justify-center rounded-xl border border-[var(--domino-border)] bg-[var(--domino-surface-subtle)] text-[var(--domino-text-muted)] transition hover:text-[var(--domino-text)]"
            >
              {theme === 'dark' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
            </button>

            {isVerifiedAuthenticated && user ? (
              <div className="relative">
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setProfileMenuOpen((o) => !o);
                    setWorkspaceMenuOpen(false);
                  }}
                  aria-expanded={profileMenuOpen}
                  className="inline-flex items-center gap-2 whitespace-nowrap rounded-xl border border-[var(--domino-border-strong)] bg-[var(--domino-surface-strong)] px-3 py-1.5 text-xs font-semibold text-[var(--domino-text)] transition hover:border-[var(--domino-accent)]"
                >
                  <UserCircle2 className="h-4 w-4 text-[var(--domino-accent)]" />
                  <span className="hidden max-w-[120px] truncate sm:inline">
                    {user.displayName || user.email}
                  </span>
                </button>

                {profileMenuOpen && (
                  <div
                    onClick={(e) => e.stopPropagation()}
                    className="glass-modal absolute right-0 top-11 z-40 w-64 rounded-2xl p-2"
                  >
                    <div className="border-b border-[var(--domino-border)] px-3 py-2">
                      <div className="truncate text-xs font-bold text-[var(--domino-text)]">
                        {user.displayName || 'DOMINO Account'}
                      </div>
                      <div className="truncate text-[11px] text-[var(--domino-text-subtle)]">{user.email}</div>
                    </div>
                    <div className="mt-1 space-y-1">
                      {isDemoSurface && (
                        <button
                          type="button"
                          onClick={() => handleNavigatePath('/app/overview')}
                          className="flex w-full items-center justify-between rounded-xl px-3 py-2 text-left text-xs font-semibold text-[var(--domino-accent)] hover:bg-[var(--domino-surface-subtle)]"
                        >
                          <span>Switch to Cloud Workspaces</span>
                          <ChevronRight className="h-3.5 w-3.5" />
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => {
                          setProfileMenuOpen(false);
                          setDestination('settings');
                        }}
                        className="flex w-full items-center gap-2 rounded-xl px-3 py-2 text-left text-xs text-[var(--domino-text)] hover:bg-[var(--domino-surface-subtle)]"
                      >
                        <Settings className="h-3.5 w-3.5 text-[var(--domino-text-subtle)]" />
                        <span>Preferences &amp; AI Routing</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => handleNavigatePath('/')}
                        className="flex w-full items-center gap-2 rounded-xl px-3 py-2 text-left text-xs text-[var(--domino-text)] hover:bg-[var(--domino-surface-subtle)]"
                      >
                        <ExternalLink className="h-3.5 w-3.5 text-[var(--domino-text-subtle)]" />
                        <span>Product Home</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleSignOut()}
                        className="flex w-full items-center gap-2 rounded-xl px-3 py-2 text-left text-xs font-semibold text-rose-600 hover:bg-rose-500/10 dark:text-rose-400"
                      >
                        <LogOut className="h-3.5 w-3.5" />
                        <span>Sign Out</span>
                      </button>
                    </div>
                  </div>
                )}
              </div>
            ) : (
              <button
                type="button"
                onClick={() => handleNavigatePath('/login')}
                className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-xl bg-[var(--domino-accent)] px-3.5 py-1.5 text-xs font-semibold text-white transition hover:opacity-95"
              >
                <LogIn className="h-3.5 w-3.5" />
                <span>Sign In</span>
              </button>
            )}
          </div>
        </header>

        {/* Subtle Demo Isolation Banner on /demo/* */}
        {isDemoSurface && (
          <div className="border-b border-[var(--domino-border)] bg-[var(--domino-cyan-soft)] px-4 py-2 text-xs text-[var(--domino-text)] lg:px-6">
            <div className="mx-auto flex max-w-[1600px] flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <FlaskConical className="h-3.5 w-3.5 shrink-0 text-[var(--domino-cyan)]" />
                <span>
                  <strong className="font-semibold">Interactive Demo Sandbox</strong> — Changes stay in memory and are
                  isolated from private Firestore workspaces.
                </span>
              </div>
              <div className="flex items-center gap-3">
                <button
                  type="button"
                  onClick={() => handleNavigatePath('/')}
                  className="font-medium text-[var(--domino-text-muted)] hover:text-[var(--domino-text)]"
                >
                  Product Overview
                </button>
                <button
                  type="button"
                  onClick={() => handleNavigatePath(isVerifiedAuthenticated ? '/app/overview' : '/register')}
                  className="font-semibold text-[var(--domino-accent)] hover:underline"
                >
                  {isVerifiedAuthenticated ? 'Open Cloud Workspaces →' : 'Create Account for Cloud Sync →'}
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Active Destination Viewport */}
        <main className="mx-auto w-full max-w-[1600px] min-w-0 flex-1 p-4 lg:p-6">
          <motion.div
            key={`${destination}-${activeWorkspace.id}`}
            initial={reducedMotion ? false : { opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
            className="min-w-0"
          >
            {destination === 'overview' && (
              <OverviewView
                workspaces={visibleWorkspaces}
                activeWorkspace={activeWorkspace}
                diagnostics={diagnostics}
                pendingAnalysisCount={analysisRunning ? 1 : 0}
                onSelectWorkspace={(id) => setActiveWorkspaceId(id)}
                onNavigate={(d) => setDestination(d)}
                onRunDemoAuthAnalysis={handleRunDemoAuthAnalysis}
                onCreateWorkspaceModal={() => setDestination('workspaces')}
              />
            )}

            {destination === 'workspaces' && (
              <WorkspacesView
                workspaces={visibleWorkspaces}
                activeWorkspaceId={activeWorkspace.id}
                isAuthenticated={!isDemoSurface && isVerifiedAuthenticated}
                onSelectWorkspace={(id) => setActiveWorkspaceId(id)}
                onOpenInGraph={(id) => {
                  setActiveWorkspaceId(id);
                  setDestination('graph');
                }}
                onCreateWorkspace={handleCreateWorkspace}
                onRenameWorkspace={handleRenameWorkspace}
                onToggleArchive={handleToggleArchive}
                onSignIn={() => handleNavigatePath('/login')}
              />
            )}

            {destination === 'repositories' && (
              <RepositoryIntelligenceView
                isAuthenticated={isVerifiedAuthenticated}
                ownerId={user?.uid ?? null}
                isDemoSurface={isDemoSurface}
                existingWorkspaces={visibleWorkspaces}
                onImportToWorkspace={handleImportRepositoryToWorkspace}
                onNotify={notify}
              />
            )}

            {destination === 'graph' && (
              <GraphStudioView
                workspace={activeWorkspace}
                activeAnalysis={activeAnalysis}
                analysisRunning={analysisRunning}
                hasUnsavedChanges={Boolean(unsavedIds[activeWorkspace.id])}
                saving={savingWorkspace}
                focusedEntityId={focusedEntityId}
                onUpdateGraph={handleUpdateGraph}
                onSaveWorkspace={handleSaveWorkspaceSnapshot}
                onRunPropagation={handleRunPropagation}
                onCancelAnalysis={handleCancelAnalysis}
                onClearPropagation={() =>
                  setActiveAnalysisByWs((prev) => ({ ...prev, [activeWorkspace.id]: null }))
                }
              />
            )}

            {destination === 'simulation' && (
              <SimulationLabView
                workspace={activeWorkspace}
                preferredProviderId={preferredProviderId}
                onSaveScenarios={handleSaveScenarios}
                onRefreshDiagnostics={() => void refreshDiagnostics()}
                onNotify={notify}
              />
            )}

            {destination === 'knowledge' && (
              <KnowledgeBaseView
                workspace={activeWorkspace}
                onUpdateKnowledge={handleUpdateKnowledge}
                onOpenEntityInGraph={(entityId) => {
                  setFocusedEntityId(entityId);
                  setDestination('graph');
                }}
              />
            )}

            {destination === 'intelligence' && (
              <IntelligenceCentreView
                workspace={activeWorkspace}
                activeAnalysis={activeAnalysis}
                preferredProviderId={preferredProviderId}
                onAcceptProposedGraphItems={handleAcceptProposedGraphItems}
                onAcceptTranslatedScenario={(scen) =>
                  handleSaveScenarios(
                    [...activeWorkspace.scenarios, scen],
                    `Saved AI-translated scenario "${scen.name}"`
                  )
                }
                onAttachAiArtifactToLatestRun={handleAttachAiArtifact}
                onNotify={notify}
              />
            )}

            {destination === 'history' && <AnalysisHistoryView workspace={activeWorkspace} />}

            {destination === 'diagnostics' && (
              <DiagnosticsView
                diagnostics={diagnostics}
                loading={diagLoading}
                onRefresh={refreshDiagnostics}
                onNotify={notify}
              />
            )}

            {destination === 'settings' && (
              <SettingsView
                user={user}
                theme={theme}
                reducedMotion={reducedMotion}
                preferredProviderId={preferredProviderId}
                activeWorkspace={activeWorkspace}
                diagnostics={diagnostics}
                onChangeTheme={handleChangeTheme}
                onToggleReducedMotion={handleToggleReducedMotion}
                onChangePreferredProvider={handleChangePreferredProvider}
                onSignIn={() => handleNavigatePath('/login')}
                onSignOut={() => void handleSignOut()}
              />
            )}
          </motion.div>
        </main>
      </div>

      {/* Overlays */}
      <CommandPalette
        open={commandOpen}
        onClose={() => setCommandOpen(false)}
        onNavigate={(d) => setDestination(d)}
        entities={activeWorkspace.entities}
        onInspectEntity={(entityId) => {
          setFocusedEntityId(entityId);
          setDestination('graph');
        }}
        extraActions={[
          {
            id: 'act-run-auth-check',
            label: 'Run Impact Propagation Check',
            section: 'Quick Actions',
            onSelect: handleRunDemoAuthAnalysis,
          },
          {
            id: 'act-toggle-theme',
            label: `Switch to ${theme === 'dark' ? 'Light' : 'Dark'} Theme`,
            section: 'Appearance',
            onSelect: handleToggleThemeQuick,
          },
          {
            id: 'act-product-home',
            label: 'Return to DOMINO Product Landing',
            section: 'Navigation',
            onSelect: () => handleNavigatePath('/'),
          },
        ]}
      />
      <ToastStack toasts={toasts} onDismiss={dismissToast} />
    </div>
  );
}
