import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {
  ApiError,
  authApi,
  clearStoredToken,
  getErrorMessage,
  getStoredToken,
  storeToken,
  UNAUTHORIZED_EVENT,
} from '@/lib/api';
import { queryClient } from '@/lib/queryClient';
import type {
  AuthUser,
  ChangePasswordInput,
  LoginCredentials,
  Role,
} from '@/types/auth';

interface AuthContextValue {
  user: AuthUser | null;
  isRestoring: boolean;
  isAuthenticated: boolean;
  restoreError: string | null;
  retryRestore: () => Promise<void>;
  login: (credentials: LoginCredentials) => Promise<AuthUser>;
  demoLogin: (role: Role) => Promise<AuthUser>;
  logout: () => void;
  changePassword: (input: ChangePasswordInput) => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | undefined>(undefined);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [isRestoring, setIsRestoring] = useState<boolean>(() => Boolean(getStoredToken()));
  const [restoreError, setRestoreError] = useState<string | null>(null);
  const restoreAttemptRef = useRef(0);

  const restoreSession = useCallback(async () => {
    const token = getStoredToken();
    if (!token) {
      setUser(null);
      setRestoreError(null);
      setIsRestoring(false);
      return;
    }

    const attempt = ++restoreAttemptRef.current;
    setIsRestoring(true);
    setRestoreError(null);

    try {
      const { user: currentUser } = await authApi.me();
      if (attempt !== restoreAttemptRef.current) return;
      setUser(currentUser);
    } catch (error) {
      if (attempt !== restoreAttemptRef.current) return;
      if (error instanceof ApiError && (error.status === 401 || error.status === 403)) {
        clearStoredToken();
        setUser(null);
        setRestoreError(null);
      } else {
        // Network or server failure: keep the stored token so the user can retry.
        setUser(null);
        setRestoreError(getErrorMessage(error));
      }
    } finally {
      if (attempt === restoreAttemptRef.current) {
        setIsRestoring(false);
      }
    }
  }, []);

  useEffect(() => {
    void restoreSession();
    return () => {
      restoreAttemptRef.current += 1;
    };
  }, [restoreSession]);

  useEffect(() => {
    const handleUnauthorized = () => {
      clearStoredToken();
      queryClient.clear();
      setUser(null);
      setRestoreError(null);
    };

    window.addEventListener(UNAUTHORIZED_EVENT, handleUnauthorized);
    return () => window.removeEventListener(UNAUTHORIZED_EVENT, handleUnauthorized);
  }, []);

  const login = useCallback(async (credentials: LoginCredentials) => {
    queryClient.clear();
    const response = await authApi.login(credentials);
    storeToken(response.token);
    setRestoreError(null);
    setUser(response.user);
    return response.user;
  }, []);

  const demoLogin = useCallback(async (role: Role) => {
    queryClient.clear();
    const response = await authApi.demoLogin(role);
    storeToken(response.token);
    setRestoreError(null);
    setUser(response.user);
    return response.user;
  }, []);

  const logout = useCallback(() => {
    // The token is attached synchronously by api request before we clear it.
    void authApi.logout().catch(() => undefined);
    clearStoredToken();
    setRestoreError(null);
    queryClient.clear();
    setUser(null);
  }, []);

  const changePassword = useCallback(async (input: ChangePasswordInput) => {
    await authApi.changePassword(input);
  }, []);

  const value = useMemo<AuthContextValue>(
    () => ({
      user,
      isRestoring,
      isAuthenticated: Boolean(user),
      restoreError,
      retryRestore: restoreSession,
      login,
      demoLogin,
      logout,
      changePassword,
    }),
    [
      user,
      isRestoring,
      restoreError,
      restoreSession,
      login,
      demoLogin,
      logout,
      changePassword,
    ],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used inside an AuthProvider');
  }
  return context;
}
