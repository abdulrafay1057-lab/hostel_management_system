import { useEffect, useState } from 'react'
import type { AuthUser } from './api'

const get = () => window.location.hash.replace(/^#/, '') || '/'
export function usePath() {
  const [p, setP] = useState(get)
  useEffect(() => {
    const h = () => {
      setP(get())
      window.scrollTo(0, 0)
    }
    window.addEventListener('hashchange', h)
    return () => window.removeEventListener('hashchange', h)
  }, [])
  return p
}
export const go = (to: string) => {
  window.location.hash = to
}

const routeRules: Record<string, AuthUser['role'][]> = {
  '/': ['admin', 'staff', 'student'],
  '/profile': ['student'],
  '/students': ['admin', 'staff'],
  '/rooms': ['admin', 'staff', 'student'],
  '/checkin': ['admin', 'staff', 'student'],
  '/payments': ['admin', 'staff', 'student'],
  '/maintenance': ['admin', 'staff', 'student'],
  '/reports': ['admin'],
  '/accounts': ['admin'],
  '/activity': ['admin'],
}

export function routeAccess(path: string, role: AuthUser['role']) {
  const base = path.split('?')[0] || '/'
  if (base.startsWith('/profile/') && base !== '/profile') return 'unknown' as const
  const route = Object.keys(routeRules)
    .filter((candidate) => candidate !== '/')
    .find((candidate) => base === candidate || base.startsWith(candidate + '/'))
    ?? (base === '/' ? '/' : null)
  if (!route) return 'unknown' as const
  return routeRules[route].includes(role) ? 'allowed' as const : 'forbidden' as const
}
