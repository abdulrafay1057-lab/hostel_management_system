import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { authApi, getToken, registerUnauthorizedHandler, setToken, type AuthUser } from './api'
import { createSessionLogout } from './sessionLogout'

type AuthCtx = {
  user: AuthUser | null
  loading: boolean
  login: (email: string, password: string) => Promise<void>
  register: (registrationCode: string, email: string, password: string) => Promise<void>
  refreshUser: () => Promise<void>
  logout: () => Promise<void>
  logoutPending: boolean
  logoutError: string | null
}

const C = createContext<AuthCtx>(null as never)
export const useAuth = () => useContext(C)

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<AuthUser | null>(null)
  const [loading, setLoading] = useState(true)
  const [logoutPending, setLogoutPending] = useState(false)
  const [logoutError, setLogoutError] = useState<string | null>(null)

  useEffect(() => registerUnauthorizedHandler(() => {
    setUser(null)
    setLogoutPending(false)
    setLogoutError(null)
  }), [])

  useEffect(() => {
    const token = getToken()
    if (!token) {
      setLoading(false)
      return
    }
    authApi
      .me()
      .then((res) => setUser(res.user))
      .catch(() => {
        // A 401 is handled centrally. Keep the token on network and server errors
        // so a temporary outage does not invalidate the user's session.
      })
      .finally(() => setLoading(false))
  }, [])

  const login = useCallback(async (email: string, password: string) => {
    const res = await authApi.login(email, password)
    setToken(res.token)
    setUser(res.user)
    setLogoutPending(false)
    setLogoutError(null)
  }, [])

  const register = useCallback(async (registrationCode: string, email: string, password: string) => {
    const res = await authApi.register({ registrationCode, email, password })
    setToken(res.token)
    setUser(res.user)
    setLogoutPending(false)
    setLogoutError(null)
  }, [])

  const refreshUser = useCallback(async () => {
    const res = await authApi.me()
    setUser(res.user)
  }, [])

  const logout = useMemo(() => createSessionLogout({
    currentToken: getToken,
    revoke: (token) => authApi.logout(token),
    onStart: () => { setLogoutPending(true); setLogoutError(null) },
    onSuccess: () => { setToken(null); setUser(null); setLogoutPending(false); setLogoutError(null) },
    onFailure: () => setLogoutError('Could not confirm server sign-out. Your local session is still active; retry when the service is available.'),
    onFinish: () => setLogoutPending(false),
    onMissingToken: () => { setUser(null); setLogoutPending(false); setLogoutError(null) },
  }), [])

  return <C.Provider value={{ user, loading, login, register, refreshUser, logout, logoutPending, logoutError }}>{children}</C.Provider>
}
