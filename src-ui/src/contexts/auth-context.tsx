import { createContext, useContext, useState, useEffect, useCallback } from 'react';
import type { UserResponse } from '@/types/api';
import { useLocation } from 'react-router-dom';
import * as api from '@/services/api';
import { isLeft } from '@/lib/sign-in-address';
import { clearStoredForms } from '@/lib/profile-forms-storage';
import { clearStoredDrafts } from '@/lib/draft-storage';

interface AuthContextValue {
  user: UserResponse | null;
  isAuthenticated: boolean;
  isLoading: boolean;
  /** The server does not answer, so it is not known yet who is signed in. */
  unreachable: boolean;
  login: (email: string, password: string) => Promise<void>;
  register: (email: string, password: string) => Promise<void>;
  logout: () => void;
}

// After signing in the browser loads a new page; what waits for it never goes on.
const newPage = () => new Promise<never>(() => {});

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const location = useLocation();
  const [user, setUser] = useState<UserResponse | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [unreachable, setUnreachable] = useState(false);

  // Fixed for the life of the page: it was opened for nobody (see lib/sign-in-address.ts).
  const [openedForNobody] = useState(() => isLeft(location.search));

  const checkAuth = useCallback(async () => {
    const token = openedForNobody ? null : localStorage.getItem('authToken');
    if (!token) {
      setUnreachable(false);
      setIsLoading(false);
      return;
    }
    try {
      const me = await api.getMe();
      setUser(me);
      setUnreachable(false);
      setIsLoading(false);
    } catch (err) {
      // A refused token (401) opens the sign-in page, see services/api.ts. Anything else, a
      // deploy for one, says nothing about the person: they stay signed in, and we ask again.
      if ((err as { response?: { status?: number } })?.response?.status !== 401) {
        setUnreachable(true);
      } else {
        // Nobody is signed in (as far as this page knows): the sign-in page, not a spinner that
        // waits for the browser to load another page.
        setUnreachable(false);
        setIsLoading(false);
      }
    }
  }, [openedForNobody]);

  useEffect(() => {
    void checkAuth();
  }, [checkAuth]);

  useEffect(() => {
    if (!unreachable) return;
    const timer = setInterval(() => void checkAuth(), 3000);
    return () => clearInterval(timer);
  }, [unreachable, checkAuth]);

  const login = async (email: string, password: string) => {
    const res = await api.login({ email, password });
    api.changePerson(res.access_token);
    await newPage();
  };

  const register = async (email: string, password: string) => {
    const res = await api.register({ email, password });
    api.changePerson(res.access_token);
    await newPage();
  };

  // The server keeps nothing about a sign-in: without the token the person is signed out, and
  // there is no answer to wait for.
  // An explicit log out takes the kept Profile forms and drafts with it.
  const logout = () => {
    clearStoredForms();
    clearStoredDrafts();
    api.changePerson(null);
  };

  return (
    <AuthContext.Provider
      value={{ user, isAuthenticated: !!user, isLoading, unreachable, login, register, logout }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
}
