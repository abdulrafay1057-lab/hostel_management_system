import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react'
import { authApi, getToken, registerUnauthorizedHandler, setToken, type AuthUser } from './api'

type AuthCtx = {
  user: AuthUser | null
  loading: boolean
  login: (email: string, password: string) => Promise<void>
  register: (registrationCode: string, email: string, password: string) => Promise<void>
  refreshUser: () => Promise<void>
  logout: () => void
}

const C = createContext<AuthCtx>(null as never)
export const useAuth = () => useContext(C)

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<AuthUser | null>(null)
  const [loading, setLoading] = useState(true)

  useEffect(() => registerUnauthorizedHandler(() => {
    setUser((current) => current ? null : current)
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
  }, [])

  const register = useCallback(async (registrationCode: string, email: string, password: string) => {
    const res = await authApi.register({ registrationCode, email, password })
    setToken(res.token)
    setUser(res.user)
  }, [])

  const refreshUser = useCallback(async () => {
    const res = await authApi.me()
    setUser(res.user)
  }, [])

  const logout = useCallback(() => {
    setToken(null)
    setUser(null)
  }, [])

  return <C.Provider value={{ user, loading, login, register, refreshUser, logout }}>{children}</C.Provider>
}
