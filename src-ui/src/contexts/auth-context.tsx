import { createContext, useContext, useState, useEffect, useCallback } from 'react';
import type { UserResponse } from '@/types/api';
import * as api from '@/services/api';

interface AuthContextValue {
  user: UserResponse | null;
  isAuthenticated: boolean;
  isLoading: boolean;
  login: (email: string, password: string) => Promise<void>;
  register: (email: string, password: string) => Promise<void>;
  logout: () => Promise<void>;
}

// After signing in or out the browser loads a new page; what waits for it never goes on.
const newPage = () => new Promise<never>(() => {});

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<UserResponse | null>(null);
  const [isLoading, setIsLoading] = useState(true);

  const checkAuth = useCallback(async () => {
    const token = localStorage.getItem('authToken');
    if (!token) {
      setIsLoading(false);
      return;
    }
    try {
      const me = await api.getMe();
      setUser(me);
    } catch {
      api.changePerson(null);
      setUser(null);
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    checkAuth();
  }, [checkAuth]);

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

  const logout = async () => {
    try {
      await api.logout();
    } catch {
      // The server keeps nothing about a sign-in: without the token the person is signed out.
    }
    api.changePerson(null);
    await newPage();
  };

  return (
    <AuthContext.Provider
      value={{ user, isAuthenticated: !!user, isLoading, login, register, logout }}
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
