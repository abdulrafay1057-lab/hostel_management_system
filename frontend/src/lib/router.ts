import { useEffect, useState } from 'react'
import { AUTH_USER_ROLES, isAuthUserRole, type AuthUserRole } from './api.ts'

const get = () => window.location.hash.replace(/^#/, '') || '/'
export const isPublicApplicationRoute = (path: string) => {
  const base = path.split('?')[0] || '/'
  return base === '/apply' || base === '/track-application'
}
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

const operationalRoles: AuthUserRole[] = ['admin', 'warden', 'office_staff', 'staff']
const dashboardRoles: AuthUserRole[] = [...operationalRoles, 'student', 'security_staff', 'university_management']

export const routeRules: Record<string, AuthUserRole[]> = {
  '/': dashboardRoles,
  '/profile': ['student'],
  '/students': operationalRoles,
  '/rooms': [...operationalRoles, 'student'],
  '/checkin': [...operationalRoles, 'student'],
  '/payments': [...operationalRoles, 'student'],
  '/fees': ['admin', 'office_staff', 'student'],
  '/maintenance': [...operationalRoles, 'student'],
  '/reports': ['admin', 'university_management'],
  '/accounts': ['admin'],
  '/academic-sessions': ['admin'],
  '/activity': ['admin'],
  '/applications': ['admin', 'warden', 'office_staff'],
  '/renewals': ['admin', 'warden', 'office_staff', 'student'],
  '/transfers': ['admin', 'warden', 'office_staff', 'student'],
  '/hostel-services': ['admin', 'warden', 'student'],
  '/visitors': ['admin', 'warden', 'office_staff', 'security_staff', 'student'],
  '/notices': [...AUTH_USER_ROLES],
  '/complaints': ['admin', 'warden', 'student'],
}

export const ROLE_NAVIGATION = {
  admin: [
    { to: '/', label: 'Dashboard', icon: 'dashboard' },
    { to: '/students', label: 'Students', icon: 'users' },
    { to: '/rooms', label: 'Hostels, Rooms & Beds', icon: 'bed' },
    { to: '/checkin', label: 'Check-in / out', icon: 'door' },
    { to: '/payments', label: 'Payments', icon: 'card' },
    { to: '/fees', label: 'Fee Management', icon: 'card' },
    { to: '/maintenance', label: 'Maintenance', icon: 'wrench' },
    { to: '/reports', label: 'Reports', icon: 'info' },
    { to: '/accounts', label: 'Institutional Accounts', icon: 'users' },
    { to: '/academic-sessions', label: 'Academic Sessions', icon: 'info' },
    { to: '/activity', label: 'Activity', icon: 'info' },
    { to: '/applications', label: 'Applications', icon: 'users' },
    { to: '/renewals', label: 'Renewals', icon: 'info' },
    { to: '/transfers', label: 'Transfers', icon: 'refresh' },
    { to: '/hostel-services', label: 'Hostel Services', icon: 'info' },
    { to: '/visitors', label: 'Visitors', icon: 'users' },
    { to: '/notices', label: 'Notices', icon: 'info' },
    { to: '/complaints', label: 'Complaints', icon: 'info' },
  ],
  warden: [
    { to: '/', label: 'Dashboard', icon: 'dashboard' },
    { to: '/students', label: 'Students', icon: 'users' },
    { to: '/rooms', label: 'Hostels, Rooms & Beds', icon: 'bed' },
    { to: '/checkin', label: 'Check-in / out', icon: 'door' },
    { to: '/payments', label: 'Payments', icon: 'card' },
    { to: '/maintenance', label: 'Maintenance', icon: 'wrench' },
    { to: '/applications', label: 'Applications', icon: 'users' },
    { to: '/renewals', label: 'Renewals', icon: 'info' },
    { to: '/transfers', label: 'Transfers', icon: 'refresh' },
    { to: '/hostel-services', label: 'Hostel Services', icon: 'info' },
    { to: '/visitors', label: 'Visitors', icon: 'users' },
    { to: '/notices', label: 'Notices', icon: 'info' },
    { to: '/complaints', label: 'Complaints', icon: 'info' },
  ],
  office_staff: [
    { to: '/', label: 'Dashboard', icon: 'dashboard' },
    { to: '/students', label: 'Students', icon: 'users' },
    { to: '/rooms', label: 'Rooms & Beds', icon: 'bed' },
    { to: '/checkin', label: 'Check-in / out', icon: 'door' },
    { to: '/payments', label: 'Payments', icon: 'card' },
    { to: '/fees', label: 'Fees', icon: 'card' },
    { to: '/maintenance', label: 'Maintenance', icon: 'wrench' },
    { to: '/applications', label: 'Applications', icon: 'users' },
    { to: '/renewals', label: 'Renewals', icon: 'info' },
    { to: '/transfers', label: 'Transfers', icon: 'refresh' },
    { to: '/visitors', label: 'Visitors', icon: 'users' },
    { to: '/notices', label: 'Notices', icon: 'info' },
  ],
  staff: [
    { to: '/', label: 'Dashboard', icon: 'dashboard' },
    { to: '/students', label: 'Students', icon: 'users' },
    { to: '/rooms', label: 'Rooms & Beds', icon: 'bed' },
    { to: '/checkin', label: 'Check-in / out', icon: 'door' },
    { to: '/payments', label: 'Payments', icon: 'card' },
    { to: '/maintenance', label: 'Maintenance', icon: 'wrench' },
    { to: '/notices', label: 'Notices', icon: 'info' },
  ],
  student: [
    { to: '/', label: 'Dashboard', icon: 'dashboard' },
    { to: '/profile', label: 'My Profile', icon: 'users' },
    { to: '/rooms', label: 'My Room', icon: 'bed' },
    { to: '/checkin', label: 'My Check-in History', icon: 'door' },
    { to: '/payments', label: 'My Payments', icon: 'card' },
    { to: '/fees', label: 'My Fees', icon: 'card' },
    { to: '/maintenance', label: 'My Maintenance', icon: 'wrench' },
    { to: '/renewals', label: 'My Renewals', icon: 'info' },
    { to: '/transfers', label: 'My Transfers', icon: 'refresh' },
    { to: '/hostel-services', label: 'Hostel Services', icon: 'info' },
    { to: '/visitors', label: 'My Visitors', icon: 'users' },
    { to: '/notices', label: 'Notices', icon: 'info' },
    { to: '/complaints', label: 'My Complaints', icon: 'info' },
  ],
  security_staff: [
    { to: '/visitors', label: 'Visitors', icon: 'users' },
    { to: '/notices', label: 'Notices', icon: 'info' },
  ],
  university_management: [
    { to: '/reports', label: 'Reports', icon: 'info' },
    { to: '/notices', label: 'Notices', icon: 'info' },
  ],
} satisfies Record<AuthUserRole, { to: string; label: string; icon: string }[]>

export const navigationForRole = (role: string | undefined) => isAuthUserRole(role) ? ROLE_NAVIGATION[role] : []
export const housingInventoryRoles: AuthUserRole[] = ['admin', 'warden', 'staff', 'office_staff']
export const canManageHousingInventory = (role: string | undefined) => role === 'admin' || role === 'warden'
export const canViewHousingInventory = (role: string | undefined) => !!role && ((isAuthUserRole(role) && housingInventoryRoles.includes(role)) || role === 'student')
export const canLoadStudentCollection = (role: string | undefined) => !!role && ['admin', 'warden', 'staff', 'office_staff'].includes(role)
export const canOperateAllotments = (role: string | undefined) => role === 'admin' || role === 'warden' || role === 'staff' || role === 'office_staff'
export const canResolveLegacyAllotments = (role: string | undefined) => role === 'admin' || role === 'warden'
export const canReviewApplications = (role: string | undefined) => role === 'admin' || role === 'warden' || role === 'office_staff'
export const canManageAcademicSessions = (role: string | undefined) => role === 'admin'
export const canDecideApplications = (role: string | undefined) => role === 'admin' || role === 'warden'
export const canCreateStudents = (role: string | undefined) => role === 'admin' || role === 'warden' || role === 'staff' || role === 'office_staff'
export const canLoadOperationalRecords = (role: string | undefined) => isAuthUserRole(role) && operationalRoles.includes(role)
export const canLoadOperationalDashboard = (role: string | undefined) => canLoadOperationalRecords(role)
export const canLoadDashboardAlerts = (role: string | undefined) => canLoadOperationalRecords(role) || role === 'student'
export const isRestrictedLandingRole = (role: string | undefined) => role === 'security_staff' || role === 'university_management'
export const fallbackRouteForRole = (role: string | undefined) => role === 'warden' || role === 'office_staff' ? '/rooms' : '/'

export function routeAccess(path: string, role: string | undefined) {
  const base = path.split('?')[0] || '/'
  if (base.startsWith('/profile/') && base !== '/profile') return 'unknown' as const
  const route = Object.keys(routeRules)
    .filter((candidate) => candidate !== '/')
    .find((candidate) => base === candidate || base.startsWith(candidate + '/'))
    ?? (base === '/' ? '/' : null)
  if (!route) return 'unknown' as const
  if (!isAuthUserRole(role) || !AUTH_USER_ROLES.includes(role)) return 'forbidden' as const
  return routeRules[route].includes(role) ? 'allowed' as const : 'forbidden' as const
}
