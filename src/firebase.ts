import { initializeApp } from 'firebase/app';
import {
  GoogleAuthProvider,
  createUserWithEmailAndPassword,
  getAuth,
  sendEmailVerification,
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
  signInWithPopup,
  signOut,
  updateProfile,
} from 'firebase/auth';
import { getFirestore } from 'firebase/firestore';
import firebaseConfig from '../firebase-applet-config.json';

const app = initializeApp(firebaseConfig);
export const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);
export const auth = getAuth(app);
export const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: 'select_account' });

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

export async function signInWithGoogle() {
  return signInWithPopup(auth, googleProvider);
}

export async function signInWithEmail(email: string, password: string) {
  return signInWithEmailAndPassword(auth, email.trim(), password);
}

export async function registerWithEmail(email: string, password: string, displayName: string) {
  const credential = await createUserWithEmailAndPassword(auth, email.trim(), password);
  if (displayName.trim()) {
    await updateProfile(credential.user, { displayName: displayName.trim() });
  }
  try {
    await sendEmailVerification(credential.user);
  } catch {
    // Verification email delivery failure should not hide successful account creation; UI prompts user to resend
  }
  return credential;
}

export async function sendPasswordReset(email: string) {
  return sendPasswordResetEmail(auth, email.trim());
}

export async function resendVerificationEmail() {
  if (!auth.currentUser) {
    throw new Error('No active authenticated user to verify.');
  }
  return sendEmailVerification(auth.currentUser);
}

export async function reloadCurrentUser() {
  if (!auth.currentUser) return null;
  await auth.currentUser.reload();
  return auth.currentUser;
}

export async function signOutUser() {
  return signOut(auth);
}

export interface FriendlyAuthError {
  code: string;
  message: string;
  recoveryHint?: string;
}

export function getFriendlyAuthError(error: unknown): FriendlyAuthError {
  const code =
    typeof error === 'object' && error !== null && 'code' in error
      ? String((error as { code?: unknown }).code ?? '')
      : '';

  switch (code) {
    case 'auth/invalid-credential':
    case 'auth/wrong-password':
    case 'auth/user-not-found':
      return {
        code,
        message: 'Email address or password did not match an active account.',
        recoveryHint: 'Check your credentials, reset your password, or sign in with Google.',
      };
    case 'auth/invalid-email':
      return {
        code,
        message: 'Please enter a valid email address.',
      };
    case 'auth/email-already-in-use':
      return {
        code,
        message: 'An account with this email already exists.',
        recoveryHint: 'Sign in with your existing account or use password recovery.',
      };
    case 'auth/weak-password':
      return {
        code,
        message: 'Password is too weak. Use at least 8 characters with letters and numbers.',
      };
    case 'auth/operation-not-allowed':
      return {
        code,
        message: 'Email & password sign-in is not currently enabled on this Firebase project.',
        recoveryHint: 'Use Continue with Google below, or enable Email/Password in Firebase Authentication console.',
      };
    case 'auth/too-many-requests':
      return {
        code,
        message: 'Too many authentication attempts. Please wait a moment before trying again.',
      };
    case 'auth/popup-closed-by-user':
      return {
        code,
        message: 'Google sign-in popup was closed before completion.',
      };
    case 'auth/popup-blocked':
      return {
        code,
        message: 'Your browser blocked the sign-in popup window.',
        recoveryHint: 'Allow popups for this site and click Continue with Google again.',
      };
    case 'auth/network-request-failed':
      return {
        code,
        message: 'Network error while reaching Firebase Authentication.',
        recoveryHint: 'Check your internet connection and try again.',
      };
    default:
      return {
        code: code || 'auth/unknown',
        message:
          error instanceof Error && error.message
            ? error.message.replace(/^Firebase:\s*/i, '')
            : 'Authentication could not be completed. Please try again.',
      };
  }
}

/**
 * Tracks Firestore connectivity cleanly from authorized reads/writes instead of
 * probing a denied collection on unauthenticated page load.
 */
export let firestoreConnectionState: 'idle' | 'checking' | 'connected' | 'offline' = 'idle';

export function setFirestoreConnectionState(
  next: 'idle' | 'checking' | 'connected' | 'offline'
): void {
  firestoreConnectionState = next;
}
