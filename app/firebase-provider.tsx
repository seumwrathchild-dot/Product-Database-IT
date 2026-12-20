import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import {
  onAuthStateChanged,
  signInWithPopup,
  signOut,
  type User,
} from "firebase/auth";
import {
  auth,
  clearCachedDriveAccessToken,
  createGoogleAuthProvider,
  extractDriveAccessToken,
  getCachedDriveAccessToken,
  setCachedDriveAccessToken,
} from "@/lib/firebase";
import { ensureUserProfile } from "@/lib/firestore-store";
import { formatFirestoreErrorMessage } from "@/lib/firestore-errors";
import { ProductWorkspace } from "./product-workspace";

export type FirebaseAuthContextValue = {
  user: User;
  driveAccessToken: string | null;
  connectGoogleDrive: () => Promise<string | null>;
  clearDriveToken: () => void;
  logOut: () => Promise<void>;
};

const FirebaseAuthContext = createContext<FirebaseAuthContextValue | null>(null);

export function useFirebaseAuth(): FirebaseAuthContextValue {
  const ctx = useContext(FirebaseAuthContext);
  if (!ctx) {
    throw new Error("useFirebaseAuth must be used inside FirebaseWorkspaceShell.");
  }
  return ctx;
}

function GoogleLogoSvg() {
  return (
    <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
      <path
        fill="#4285F4"
        d="M23.49 12.27c0-.79-.07-1.54-.2-2.27H12v4.51h6.47c-.29 1.48-1.14 2.73-2.4 3.58v3h3.86c2.26-2.09 3.56-5.17 3.56-8.82z"
      />
      <path
        fill="#34A853"
        d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.86-3c-1.08.72-2.45 1.16-4.07 1.16-3.13 0-5.78-2.11-6.73-4.96H1.29v3.09C3.26 21.3 7.31 24 12 24z"
      />
      <path
        fill="#FBBC05"
        d="M5.27 14.29c-.25-.72-.38-1.49-.38-2.29s.14-1.57.38-2.29V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.98-3.09z"
      />
      <path
        fill="#EA4335"
        d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.98 3.09c.95-2.85 3.6-4.96 6.73-4.96z"
      />
    </svg>
  );
}

export function FirebaseWorkspaceShell({ children }: { children?: ReactNode }) {
  const [authReady, setAuthReady] = useState(false);
  const [profileReady, setProfileReady] = useState(false);
  const [user, setUser] = useState<User | null>(null);
  const [driveAccessToken, setDriveAccessToken] = useState<string | null>(() =>
    getCachedDriveAccessToken(),
  );
  const [signingIn, setSigningIn] = useState(false);
  const [authNotice, setAuthNotice] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    const unsubscribe = onAuthStateChanged(auth, async (nextUser) => {
      if (!active) return;
      setUser(nextUser);
      setAuthReady(true);

      if (!nextUser) {
        clearCachedDriveAccessToken();
        setDriveAccessToken(null);
        setProfileReady(false);
        return;
      }

      try {
        await ensureUserProfile(nextUser);
        if (!active) return;
        setProfileReady(true);
        setAuthNotice(null);
      } catch (error) {
        if (!active) return;
        setProfileReady(false);
        setAuthNotice(formatFirestoreErrorMessage(error));
      }
    });

    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  const signInWithGoogle = useCallback(async () => {
    setSigningIn(true);
    setAuthNotice(null);
    try {
      const provider = createGoogleAuthProvider(true);
      const result = await signInWithPopup(auth, provider);
      const token = extractDriveAccessToken(result);
      setDriveAccessToken(token);
      await ensureUserProfile(result.user);
      setProfileReady(true);
    } catch (error) {
      const code = (error as { code?: string })?.code ?? "";
      if (code === "auth/popup-closed-by-user" || code === "auth/cancelled-popup-request") {
        setAuthNotice("Sign-in window was closed before completing.");
      } else {
        setAuthNotice(formatFirestoreErrorMessage(error, "Could not sign in with Google."));
      }
    } finally {
      setSigningIn(false);
    }
  }, []);

  const connectGoogleDrive = useCallback(async (): Promise<string | null> => {
    setAuthNotice(null);
    try {
      const provider = createGoogleAuthProvider(true);
      const result = await signInWithPopup(auth, provider);
      const token = extractDriveAccessToken(result);
      setCachedDriveAccessToken(token);
      setDriveAccessToken(token);
      return token;
    } catch (error) {
      const code = (error as { code?: string })?.code ?? "";
      if (code === "auth/popup-closed-by-user" || code === "auth/cancelled-popup-request") {
        return null;
      }
      throw error;
    }
  }, []);

  const clearDriveToken = useCallback(() => {
    clearCachedDriveAccessToken();
    setDriveAccessToken(null);
  }, []);

  const logOut = useCallback(async () => {
    clearCachedDriveAccessToken();
    setDriveAccessToken(null);
    setProfileReady(false);
    await signOut(auth);
  }, []);

  const contextValue = useMemo<FirebaseAuthContextValue | null>(() => {
    if (!user) return null;
    return {
      user,
      driveAccessToken,
      connectGoogleDrive,
      clearDriveToken,
      logOut,
    };
  }, [user, driveAccessToken, connectGoogleDrive, clearDriveToken, logOut]);

  if (!authReady) {
    return (
      <div className="auth-shell">
        <div className="auth-card">
          <div className="brand-title">Product Database (IT)</div>
          <p className="muted">Checking your session...</p>
        </div>
      </div>
    );
  }

  if (!user || !profileReady || !contextValue) {
    return (
      <div className="auth-shell">
        <div className="auth-card">
          <p className="eyebrow">IT Product Quality &amp; Warranty Workspace</p>
          <h1>Product Database (IT)</h1>
          <p className="auth-copy">
            Sign in with your Google account to sync your private IT Repair, Sales, Replacement,
            and Model Release Date workspace, connect Google Drive folders, and export Excel
            reports.
          </p>
          <ul className="auth-points">
            <li>Matches IT Sales SL No to Repair Barcode using Sale Date</li>
            <li>Automatically skips Sales rows where Product is N/A</li>
            <li>Stores workbook rows locally in your browser and syncs settings to Firestore</li>
          </ul>
          {authNotice ? <p className="status error">{authNotice}</p> : null}
          <button
            type="button"
            className="google-signin-btn"
            onClick={() => void signInWithGoogle()}
            disabled={signingIn}
          >
            <GoogleLogoSvg />
            <span>{signingIn ? "Signing in..." : "Sign in with Google"}</span>
          </button>
          <p className="muted auth-footnote">
            Google Drive access is kept strictly in memory for your active session and is never
            written to browser storage.
          </p>
        </div>
      </div>
    );
  }

  return (
    <FirebaseAuthContext.Provider value={contextValue}>
      {children ?? <ProductWorkspace />}
    </FirebaseAuthContext.Provider>
  );
}
