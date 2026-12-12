import React, { useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  Eye,
  EyeOff,
  FlaskConical,
  Loader2,
  MailCheck,
  Moon,
  RefreshCw,
  ShieldCheck,
  Sun,
} from 'lucide-react';
import type { User } from 'firebase/auth';
import {
  getFriendlyAuthError,
  registerWithEmail,
  reloadCurrentUser,
  resendVerificationEmail,
  sendPasswordReset,
  signInWithEmail,
  signInWithGoogle,
  signOutUser,
} from '../firebase';
import type { ThemeMode } from '../types/domino';
import type { AuthRouteMode } from '../utils/router';
import { DominoLogo } from '../components/common/DominoLogo';
import { Reveal } from '../components/motion/MotionPrimitives';

interface AuthViewProps {
  mode: AuthRouteMode;
  redirectTo: string | null;
  currentUser: User | null;
  theme: ThemeMode;
  onToggleTheme: () => void;
  onNavigate: (path: string, opts?: { replace?: boolean }) => void;
  onVerificationRefresh: () => void;
}

export function AuthView({
  mode,
  redirectTo,
  currentUser,
  theme,
  onToggleTheme,
  onNavigate,
  onVerificationRefresh,
}: AuthViewProps) {
  const [displayName, setDisplayName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [googleLoading, setGoogleLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [errorHint, setErrorHint] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const [verifyBusy, setVerifyBusy] = useState(false);

  const destination = redirectTo || '/app/overview';

  const switchMode = (next: AuthRouteMode) => {
    setErrorMessage(null);
    setErrorHint(null);
    setSuccessMessage(null);
    const qs = redirectTo ? `?redirect=${encodeURIComponent(redirectTo)}` : '';
    onNavigate(`/${next}${qs}`);
  };

  const handleGoogleAuth = async () => {
    setErrorMessage(null);
    setErrorHint(null);
    setSuccessMessage(null);
    setGoogleLoading(true);
    try {
      await signInWithGoogle();
      onNavigate(destination, { replace: true });
    } catch (err) {
      const friendly = getFriendlyAuthError(err);
      setErrorMessage(friendly.message);
      setErrorHint(friendly.recoveryHint ?? null);
    } finally {
      setGoogleLoading(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage(null);
    setErrorHint(null);
    setSuccessMessage(null);

    const trimmedEmail = email.trim();
    if (!trimmedEmail || !trimmedEmail.includes('@')) {
      setErrorMessage('Enter a valid email address.');
      return;
    }

    if (mode === 'forgot-password') {
      setSubmitting(true);
      try {
        await sendPasswordReset(trimmedEmail);
        setSuccessMessage(
          `If an account exists for ${trimmedEmail}, a password reset link has been sent via Firebase Authentication.`
        );
      } catch (err) {
        const friendly = getFriendlyAuthError(err);
        setErrorMessage(friendly.message);
        setErrorHint(friendly.recoveryHint ?? null);
      } finally {
        setSubmitting(false);
      }
      return;
    }

    if (mode === 'register' && password.length < 8) {
      setErrorMessage('Choose a password with at least 8 characters.');
      return;
    }
    if (mode === 'login' && !password) {
      setErrorMessage('Enter your password to sign in.');
      return;
    }

    setSubmitting(true);
    try {
      if (mode === 'login') {
        const cred = await signInWithEmail(trimmedEmail, password);
        if (cred.user.emailVerified) {
          onNavigate(destination, { replace: true });
        } else {
          setSuccessMessage(
            'Signed in. Please verify your email address before syncing private workspaces to Firestore.'
          );
        }
      } else {
        await registerWithEmail(trimmedEmail, password, displayName);
        setSuccessMessage(
          'Account created and verification email dispatched. Verify your email to activate cloud Firestore persistence.'
        );
      }
    } catch (err) {
      const friendly = getFriendlyAuthError(err);
      setErrorMessage(friendly.message);
      setErrorHint(friendly.recoveryHint ?? null);
    } finally {
      setSubmitting(false);
    }
  };

  const handleResendVerification = async () => {
    setVerifyBusy(true);
    setErrorMessage(null);
    setSuccessMessage(null);
    try {
      await resendVerificationEmail();
      setSuccessMessage('Verification email re-sent. Check your inbox and spam folder.');
    } catch (err) {
      const friendly = getFriendlyAuthError(err);
      setErrorMessage(friendly.message);
    } finally {
      setVerifyBusy(false);
    }
  };

  const handleCheckVerification = async () => {
    setVerifyBusy(true);
    setErrorMessage(null);
    try {
      const refreshed = await reloadCurrentUser();
      onVerificationRefresh();
      if (refreshed?.emailVerified) {
        onNavigate(destination, { replace: true });
      } else {
        setErrorMessage('Email address is not marked verified yet. Click the link in your inbox, then check again.');
      }
    } catch (err) {
      const friendly = getFriendlyAuthError(err);
      setErrorMessage(friendly.message);
    } finally {
      setVerifyBusy(false);
    }
  };

  const showUnverifiedGate = Boolean(currentUser && !currentUser.emailVerified);

  return (
    <div className="domino-ambient-bg domino-grid-motif relative flex min-h-screen flex-col overflow-x-clip text-[var(--domino-text)]">
      {/* Subtle architectural background graph motif */}
      <svg
        className="pointer-events-none fixed inset-0 h-full w-full opacity-[0.16] dark:opacity-[0.14]"
        aria-hidden="true"
        viewBox="0 0 1200 800"
        preserveAspectRatio="xMidYMid slice"
      >
        <g stroke="currentColor" strokeWidth="1" fill="none" className="text-[var(--domino-accent)]">
          <path d="M120 220 Q 320 120 520 260" strokeDasharray="4 6" />
          <path d="M520 260 Q 760 360 1040 190" strokeDasharray="4 6" />
          <path d="M180 620 Q 480 480 860 610" strokeDasharray="4 6" />
          <circle cx="120" cy="220" r="6" fill="currentColor" />
          <circle cx="520" cy="260" r="7" fill="currentColor" />
          <circle cx="1040" cy="190" r="5" fill="currentColor" />
          <circle cx="180" cy="620" r="5" fill="currentColor" />
          <circle cx="860" cy="610" r="6" fill="currentColor" />
        </g>
      </svg>

      {/* Top Navigation */}
      <header className="relative z-10 mx-auto flex w-full max-w-6xl items-center justify-between px-4 py-4 sm:px-6">
        <button
          type="button"
          onClick={() => onNavigate('/')}
          className="inline-flex items-center gap-2 rounded-xl border border-[var(--domino-border)] bg-[var(--domino-surface-strong)] px-3 py-1.5 text-xs font-semibold text-[var(--domino-text-muted)] transition hover:text-[var(--domino-text)]"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          <span>Back to DOMINO</span>
        </button>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => onNavigate('/demo')}
            className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-xl border border-[var(--domino-border)] bg-[var(--domino-surface-strong)] px-3 py-1.5 text-xs font-semibold text-[var(--domino-text)] transition hover:border-[var(--domino-accent)]"
          >
            <FlaskConical className="h-3.5 w-3.5 text-[var(--domino-cyan)]" />
            <span>Explore Demo</span>
          </button>
          <button
            type="button"
            onClick={onToggleTheme}
            aria-label="Toggle color theme"
            className="inline-flex h-8 w-8 items-center justify-center rounded-xl border border-[var(--domino-border)] bg-[var(--domino-surface-strong)] text-[var(--domino-text-muted)] transition hover:text-[var(--domino-text)]"
          >
            {theme === 'dark' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
          </button>
        </div>
      </header>

      {/* Centered Frosted Auth Panel */}
      <main className="relative z-10 flex flex-1 items-center justify-center px-4 py-8 sm:px-6">
        <Reveal className="w-full max-w-md">
          <div className="glass-modal rounded-3xl p-6 sm:p-8">
            <div className="flex items-center justify-between">
              <DominoLogo size="md" showTagline />
              <span className="inline-flex items-center gap-1 text-[11px] font-medium text-[var(--domino-text-subtle)]">
                <ShieldCheck className="h-3.5 w-3.5 text-[var(--domino-cyan)]" />
                Firebase Auth
              </span>
            </div>

            {showUnverifiedGate ? (
              <div className="mt-6 space-y-4">
                <div className="rounded-2xl border border-amber-500/30 bg-amber-500/10 p-4">
                  <div className="flex items-start gap-2.5">
                    <MailCheck className="mt-0.5 h-5 w-5 shrink-0 text-amber-600 dark:text-amber-400" />
                    <div>
                      <h1 className="font-display text-base font-bold text-[var(--domino-text)]">
                        Verify your email to enable cloud sync
                      </h1>
                      <p className="mt-1 text-xs leading-relaxed text-[var(--domino-text-muted)]">
                        Signed in as <strong className="text-[var(--domino-text)]">{currentUser?.email}</strong>.
                        DOMINO&apos;s Firestore security rules require a verified email before persisting private
                        workspaces.
                      </p>
                    </div>
                  </div>
                </div>

                {errorMessage && (
                  <div className="flex items-start gap-2 rounded-xl border border-rose-500/30 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-700 dark:text-rose-300">
                    <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                    <span>{errorMessage}</span>
                  </div>
                )}
                {successMessage && (
                  <div className="flex items-start gap-2 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3.5 py-2.5 text-xs text-emerald-700 dark:text-emerald-300">
                    <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
                    <span>{successMessage}</span>
                  </div>
                )}

                <div className="flex flex-col gap-2.5">
                  <button
                    type="button"
                    disabled={verifyBusy}
                    onClick={handleCheckVerification}
                    className="inline-flex w-full items-center justify-center gap-2 rounded-2xl bg-[var(--domino-accent)] px-4 py-2.5 text-sm font-semibold text-white transition hover:opacity-95 disabled:opacity-60"
                  >
                    {verifyBusy ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
                    <span>I&apos;ve Verified — Continue to Workspace</span>
                  </button>
                  <button
                    type="button"
                    disabled={verifyBusy}
                    onClick={handleResendVerification}
                    className="w-full rounded-2xl border border-[var(--domino-border-strong)] bg-[var(--domino-surface-subtle)] px-4 py-2.5 text-xs font-semibold text-[var(--domino-text)] transition hover:border-[var(--domino-accent)]"
                  >
                    Resend Verification Email
                  </button>
                  <button
                    type="button"
                    onClick={async () => {
                      await signOutUser();
                      setSuccessMessage(null);
                      setErrorMessage(null);
                    }}
                    className="w-full py-2 text-xs font-medium text-[var(--domino-text-subtle)] hover:text-[var(--domino-text)]"
                  >
                    Sign out and use another account
                  </button>
                </div>
              </div>
            ) : (
              <>
                <div className="mt-6">
                  <h1 className="font-display text-2xl font-bold tracking-tight text-[var(--domino-text)]">
                    {mode === 'login'
                      ? 'Sign in to your workspaces'
                      : mode === 'register'
                        ? 'Create your DOMINO account'
                        : 'Reset your password'}
                  </h1>
                  <p className="mt-1.5 text-xs leading-relaxed text-[var(--domino-text-muted)]">
                    {mode === 'login'
                      ? 'Access private Firestore-synced dependency graphs, simulations, and analysis history.'
                      : mode === 'register'
                        ? 'Persist private workspaces, custom scenarios, and preference profiles across sessions.'
                        : 'Enter your account email and Firebase Authentication will send a password recovery link.'}
                  </p>
                </div>

                {/* Mode Tabs for Login / Register */}
                {mode !== 'forgot-password' && (
                  <div className="mt-5 grid grid-cols-2 gap-1 rounded-2xl border border-[var(--domino-border)] bg-[var(--domino-surface-subtle)] p-1">
                    <button
                      type="button"
                      onClick={() => switchMode('login')}
                      className={`rounded-xl py-2 text-xs font-semibold transition ${
                        mode === 'login'
                          ? 'bg-[var(--domino-surface-strong)] text-[var(--domino-text)] shadow-sm'
                          : 'text-[var(--domino-text-muted)] hover:text-[var(--domino-text)]'
                      }`}
                    >
                      Sign In
                    </button>
                    <button
                      type="button"
                      onClick={() => switchMode('register')}
                      className={`rounded-xl py-2 text-xs font-semibold transition ${
                        mode === 'register'
                          ? 'bg-[var(--domino-surface-strong)] text-[var(--domino-text)] shadow-sm'
                          : 'text-[var(--domino-text-muted)] hover:text-[var(--domino-text)]'
                      }`}
                    >
                      Create Account
                    </button>
                  </div>
                )}

                {/* Google Sign-In Primary Option */}
                {mode !== 'forgot-password' && (
                  <div className="mt-5">
                    <button
                      type="button"
                      disabled={googleLoading || submitting}
                      onClick={handleGoogleAuth}
                      className="flex w-full items-center justify-center gap-2.5 rounded-2xl border border-[var(--domino-border-strong)] bg-[var(--domino-surface-strong)] px-4 py-2.5 text-sm font-semibold text-[var(--domino-text)] shadow-sm transition hover:border-[var(--domino-accent)] disabled:opacity-60"
                    >
                      {googleLoading ? (
                        <Loader2 className="h-4 w-4 animate-spin text-[var(--domino-accent)]" />
                      ) : (
                        <svg className="h-4 w-4" viewBox="0 0 24 24" aria-hidden="true">
                          <path
                            fill="#4285F4"
                            d="M23.49 12.27c0-.79-.07-1.54-.2-2.27H12v4.3h6.44a5.5 5.5 0 0 1-2.39 3.61v3h3.87c2.26-2.08 3.57-5.15 3.57-8.64Z"
                          />
                          <path
                            fill="#34A853"
                            d="M12 24c3.24 0 5.96-1.07 7.95-2.91l-3.87-3c-1.07.72-2.45 1.15-4.08 1.15-3.14 0-5.8-2.12-6.75-4.97H1.25v3.09A12 12 0 0 0 12 24Z"
                          />
                          <path
                            fill="#FBBC05"
                            d="M5.25 14.27A7.2 7.2 0 0 1 4.88 12c0-.79.14-1.56.37-2.27V6.64H1.25A12 12 0 0 0 0 12c0 1.94.46 3.77 1.25 5.36l4-3.09Z"
                          />
                          <path
                            fill="#EA4335"
                            d="M12 4.76c1.76 0 3.35.61 4.6 1.8l3.45-3.45C17.95 1.19 15.23 0 12 0A12 12 0 0 0 1.25 6.64l4 3.09c.95-2.85 3.61-4.97 6.75-4.97Z"
                          />
                        </svg>
                      )}
                      <span>Continue with Google</span>
                    </button>

                    <div className="my-5 flex items-center gap-3 text-[11px] font-medium text-[var(--domino-text-subtle)]">
                      <div className="h-px flex-1 bg-[var(--domino-border)]" />
                      <span>or continue with email</span>
                      <div className="h-px flex-1 bg-[var(--domino-border)]" />
                    </div>
                  </div>
                )}

                {/* Feedback Messages */}
                {errorMessage && (
                  <div
                    role="alert"
                    className="mb-4 rounded-2xl border border-rose-500/30 bg-rose-500/10 p-3.5 text-xs text-rose-700 dark:text-rose-300"
                  >
                    <div className="flex items-start gap-2">
                      <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                      <div>
                        <p className="font-medium">{errorMessage}</p>
                        {errorHint && <p className="mt-1 opacity-85">{errorHint}</p>}
                      </div>
                    </div>
                  </div>
                )}

                {successMessage && (
                  <div
                    role="status"
                    className="mb-4 flex items-start gap-2 rounded-2xl border border-emerald-500/30 bg-emerald-500/10 p-3.5 text-xs text-emerald-700 dark:text-emerald-300"
                  >
                    <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
                    <span>{successMessage}</span>
                  </div>
                )}

                {/* Email Form */}
                <form onSubmit={handleSubmit} className="space-y-3.5" noValidate>
                  {mode === 'register' && (
                    <div>
                      <label
                        htmlFor="auth-name"
                        className="mb-1 block text-xs font-semibold text-[var(--domino-text)]"
                      >
                        Full Name
                      </label>
                      <input
                        id="auth-name"
                        type="text"
                        autoComplete="name"
                        value={displayName}
                        onChange={(e) => setDisplayName(e.target.value)}
                        placeholder="Alex Rivera"
                        className="w-full rounded-xl border border-[var(--domino-border-strong)] bg-[var(--domino-surface-strong)] px-3.5 py-2.5 text-sm text-[var(--domino-text)] placeholder:text-[var(--domino-text-subtle)] focus:border-[var(--domino-accent)]"
                      />
                    </div>
                  )}

                  <div>
                    <label
                      htmlFor="auth-email"
                      className="mb-1 block text-xs font-semibold text-[var(--domino-text)]"
                    >
                      Email Address
                    </label>
                    <input
                      id="auth-email"
                      type="email"
                      required
                      autoComplete="email"
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      placeholder="architect@company.com"
                      className="w-full rounded-xl border border-[var(--domino-border-strong)] bg-[var(--domino-surface-strong)] px-3.5 py-2.5 text-sm text-[var(--domino-text)] placeholder:text-[var(--domino-text-subtle)] focus:border-[var(--domino-accent)]"
                    />
                  </div>

                  {mode !== 'forgot-password' && (
                    <div>
                      <div className="mb-1 flex items-center justify-between">
                        <label
                          htmlFor="auth-password"
                          className="text-xs font-semibold text-[var(--domino-text)]"
                        >
                          Password
                        </label>
                        {mode === 'login' && (
                          <button
                            type="button"
                            onClick={() => switchMode('forgot-password')}
                            className="text-xs font-medium text-[var(--domino-accent)] hover:underline"
                          >
                            Forgot password?
                          </button>
                        )}
                      </div>
                      <div className="relative">
                        <input
                          id="auth-password"
                          type={showPassword ? 'text' : 'password'}
                          required
                          autoComplete={mode === 'register' ? 'new-password' : 'current-password'}
                          value={password}
                          onChange={(e) => setPassword(e.target.value)}
                          placeholder={mode === 'register' ? 'Minimum 8 characters' : 'Enter password'}
                          className="w-full rounded-xl border border-[var(--domino-border-strong)] bg-[var(--domino-surface-strong)] py-2.5 pl-3.5 pr-10 text-sm text-[var(--domino-text)] placeholder:text-[var(--domino-text-subtle)] focus:border-[var(--domino-accent)]"
                        />
                        <button
                          type="button"
                          onClick={() => setShowPassword((v) => !v)}
                          aria-label={showPassword ? 'Hide password' : 'Show password'}
                          className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded-lg p-1 text-[var(--domino-text-subtle)] hover:text-[var(--domino-text)]"
                        >
                          {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                        </button>
                      </div>
                    </div>
                  )}

                  <button
                    type="submit"
                    disabled={submitting || googleLoading}
                    className="mt-1 inline-flex w-full items-center justify-center gap-2 rounded-2xl bg-[var(--domino-accent)] px-4 py-2.5 text-sm font-semibold text-white shadow-sm transition hover:opacity-95 disabled:opacity-60"
                  >
                    {submitting ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <>
                        <span>
                          {mode === 'login'
                            ? 'Sign In'
                            : mode === 'register'
                              ? 'Create Account'
                              : 'Send Recovery Link'}
                        </span>
                        <ArrowRight className="h-4 w-4" />
                      </>
                    )}
                  </button>
                </form>

                {/* Bottom Links */}
                <div className="mt-5 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--domino-border)] pt-4 text-xs text-[var(--domino-text-muted)]">
                  {mode === 'forgot-password' ? (
                    <button
                      type="button"
                      onClick={() => switchMode('login')}
                      className="font-semibold text-[var(--domino-accent)] hover:underline"
                    >
                      ← Return to Sign In
                    </button>
                  ) : (
                    <span>
                      Want to explore first?{' '}
                      <button
                        type="button"
                        onClick={() => onNavigate('/demo')}
                        className="font-semibold text-[var(--domino-cyan)] hover:underline"
                      >
                        Open Demo Sandbox
                      </button>
                    </span>
                  )}
                </div>
              </>
            )}
          </div>
        </Reveal>
      </main>
    </div>
  );
}
