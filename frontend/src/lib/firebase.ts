import { initializeApp, getApps, getApp, type FirebaseApp } from "firebase/app";
import {
  getAuth,
  GoogleAuthProvider,
  signInWithPopup,
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  signOut,
  onAuthStateChanged,
  type Auth,
  type User,
} from "firebase/auth";

const firebaseConfig = {
  apiKey: process.env.NEXT_PUBLIC_FIREBASE_API_KEY || "",
  authDomain: process.env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN || "",
  projectId: process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID || "",
  appId: process.env.NEXT_PUBLIC_FIREBASE_APP_ID || "",
};

export const isFirebaseConfigured = Boolean(
  firebaseConfig.apiKey && firebaseConfig.authDomain && firebaseConfig.projectId
);

let app: FirebaseApp | null = null;
let authInstance: Auth | null = null;

if (typeof window !== "undefined" && isFirebaseConfigured) {
  app = getApps().length ? getApp() : initializeApp(firebaseConfig);
  authInstance = getAuth(app);
}

export const auth = authInstance;
export const googleProvider = new GoogleAuthProvider();

let _cachedToken: string | null = null;

if (authInstance) {
  onAuthStateChanged(authInstance, async (user) => {
    if (user) {
      try {
        _cachedToken = await user.getIdToken();
      } catch {
        _cachedToken = null;
      }
    } else {
      _cachedToken = null;
    }
  });
}

export async function getIdToken(forceRefresh = false): Promise<string | null> {
  if (!authInstance?.currentUser) return null;
  const tok = await authInstance.currentUser.getIdToken(forceRefresh);
  _cachedToken = tok;
  return tok;
}

export function getCachedIdToken(): string | null {
  return _cachedToken;
}

export async function signInWithGoogle() {
  if (!authInstance) throw new Error("Firebase is not configured");
  return signInWithPopup(authInstance, googleProvider);
}

export async function signInWithEmail(email: string, password: string) {
  if (!authInstance) throw new Error("Firebase is not configured");
  return signInWithEmailAndPassword(authInstance, email, password);
}

export async function signUpWithEmail(email: string, password: string) {
  if (!authInstance) throw new Error("Firebase is not configured");
  return createUserWithEmailAndPassword(authInstance, email, password);
}

export async function signOutUser() {
  _cachedToken = null;
  if (!authInstance) return;
  return signOut(authInstance);
}

export function subscribeToAuth(cb: (user: User | null) => void): () => void {
  if (!authInstance) {
    cb(null);
    return () => {};
  }
  return onAuthStateChanged(authInstance, cb);
}
