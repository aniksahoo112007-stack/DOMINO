import type { NavDestination } from '../types/domino';

export type AuthRouteMode = 'login' | 'register' | 'forgot-password';

export type ParsedRoute =
  | { surface: 'landing' }
  | { surface: 'auth'; authMode: AuthRouteMode; redirectTo: string | null }
  | { surface: 'demo'; nav: NavDestination }
  | { surface: 'app'; nav: NavDestination };

const VALID_NAV_SECTIONS: ReadonlySet<string> = new Set<NavDestination>([
  'overview',
  'workspaces',
  'repositories',
  'graph',
  'simulation',
  'intelligence',
  'knowledge',
  'history',
  'diagnostics',
  'settings',
]);

export function sanitizeRedirectPath(raw: string | null): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  // Prevent open redirects: allow only local /app or /demo paths
  if (!trimmed.startsWith('/app') && !trimmed.startsWith('/demo')) return null;
  if (trimmed.startsWith('//') || trimmed.includes('://')) return null;
  return trimmed;
}

export function parseLocation(pathname: string, search = ''): ParsedRoute {
  const clean = pathname.replace(/\/+$/, '') || '/';
  const params = new URLSearchParams(search);
  const redirectTo = sanitizeRedirectPath(params.get('redirect'));

  if (clean === '/' || clean === '/index.html') {
    return { surface: 'landing' };
  }

  if (clean === '/login') {
    return { surface: 'auth', authMode: 'login', redirectTo };
  }
  if (clean === '/register') {
    return { surface: 'auth', authMode: 'register', redirectTo };
  }
  if (clean === '/forgot-password') {
    return { surface: 'auth', authMode: 'forgot-password', redirectTo };
  }

  if (clean === '/demo' || clean.startsWith('/demo/')) {
    const seg = clean.slice('/demo'.length).replace(/^\//, '').split('/')[0] || 'overview';
    const nav: NavDestination = VALID_NAV_SECTIONS.has(seg) ? (seg as NavDestination) : 'overview';
    return { surface: 'demo', nav };
  }

  if (clean === '/app' || clean.startsWith('/app/')) {
    const seg = clean.slice('/app'.length).replace(/^\//, '').split('/')[0] || 'overview';
    const nav: NavDestination = VALID_NAV_SECTIONS.has(seg) ? (seg as NavDestination) : 'overview';
    return { surface: 'app', nav };
  }

  // Unknown routes fall back cleanly to public landing page
  return { surface: 'landing' };
}

export function buildSectionPath(mode: 'app' | 'demo', nav: NavDestination): string {
  return `/${mode}/${nav}`;
}

export function navigateTo(path: string, options?: { replace?: boolean }): void {
  if (typeof window === 'undefined') return;
  const current = `${window.location.pathname}${window.location.search}`;
  if (current === path) return;
  if (options?.replace) {
    window.history.replaceState({}, '', path);
  } else {
    window.history.pushState({}, '', path);
  }
  window.dispatchEvent(new Event('domino:navigate'));
}
