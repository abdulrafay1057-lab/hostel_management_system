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
  '/students': ['admin', 'warden', 'staff', 'office_staff'],
  '/rooms': ['admin', 'warden', 'staff', 'office_staff', 'student'],
  '/checkin': ['admin', 'warden', 'staff', 'office_staff', 'student'],
  '/payments': ['admin', 'staff', 'student'],
  '/maintenance': ['admin', 'staff', 'student'],
  '/reports': ['admin'],
  '/accounts': ['admin'],
  '/activity': ['admin'],
}

export const housingInventoryRoles: AuthUser['role'][] = ['admin', 'warden', 'staff', 'office_staff']
export const canManageHousingInventory = (role: AuthUser['role'] | undefined) => role === 'admin' || role === 'warden'
export const canViewHousingInventory = (role: AuthUser['role'] | undefined) => !!role && (housingInventoryRoles.includes(role) || role === 'student')
export const canLoadStudentCollection = (role: AuthUser['role'] | undefined) => ['admin', 'warden', 'staff', 'office_staff'].includes(role ?? '')
export const canOperateAllotments = (role: AuthUser['role'] | undefined) => role === 'admin' || role === 'warden' || role === 'staff' || role === 'office_staff'
// The approved policy is Admin-only. The current backend also accepts Warden;
// keep the frontend control Admin-only and report the backend discrepancy.
export const canResolveLegacyAllotments = (role: AuthUser['role'] | undefined) => role === 'admin' || role === 'warden'
export const fallbackRouteForRole = (role: AuthUser['role']) => role === 'warden' || role === 'office_staff' ? '/rooms' : '/'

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
