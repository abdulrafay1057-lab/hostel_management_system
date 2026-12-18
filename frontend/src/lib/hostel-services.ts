import { API_BASE, ApiError, request } from './api.ts'
import { formatPaisa } from './fees.ts'

export const serviceCategories = ['Mess', 'Laundry', 'Air Conditioning', 'Internet', 'Housekeeping', 'Water Supply', 'Electricity', 'Study Facilities', 'Parking', 'Other'] as const
export const requestStatuses = ['Pending', 'Approved', 'Rejected', 'In Progress', 'Completed', 'Cancelled'] as const
export type ServiceCategory = typeof serviceCategories[number]
export type ServiceStatus = typeof requestStatuses[number]
export type HostelService = {
  _id: string; name: string; category: ServiceCategory; description: string; hostelId: string
  opensAt: string; closesAt: string; availability: 'Available' | 'Unavailable'; pricePaisa: number | null
  currency: 'PKR'; createdAt: string; updatedAt: string
}
export type ServiceInput = Omit<HostelService, '_id' | 'currency' | 'createdAt' | 'updatedAt'>
export type ServiceRequest = {
  _id: string; studentId: string; serviceId: string; description: string; status: ServiceStatus
  requestedAt: string; statusHistory: { status: ServiceStatus; actorId: string; at: string; reason?: string | null }[]
  createdAt: string; updatedAt: string
}
export type Page<T> = { data: T[]; page: number; limit: number; total: number }
export type RequestFilters = { page?: number; limit?: number; status?: ServiceStatus; hostelId?: string; serviceId?: string; from?: string; to?: string }
export const canViewServices = (role?: string) => role === 'student' || role === 'admin' || role === 'warden'
export const canManageServices = (role?: string) => role === 'admin' || role === 'warden'
export const requestActions = (role: string | undefined, status: ServiceStatus): Array<'cancel' | 'approve' | 'reject' | 'start' | 'complete'> => {
  if (role === 'student' && status === 'Pending') return ['cancel']
  if (!canManageServices(role)) return []
  if (status === 'Pending') return ['approve', 'reject']
  if (status === 'Approved') return ['start']
  if (status === 'In Progress') return ['complete']
  return []
}
export const validServiceText = (s: string, max: number) => !!s.trim() && s.trim().length <= max && !/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]|<\/?[a-z][^>]*>/i.test(s)
export const servicePriceLabel = (paisa: number | null) => paisa === null ? 'Not listed' : formatPaisa(paisa)
export const matchesService = (service: HostelService, search: string, category: string) =>
  (!category || service.category === category) && [service.name, service.description, service.category].some(v => v.toLowerCase().includes(search.trim().toLowerCase()))
export function createServiceActionGate() {
  let busy = false
  return { acquire() { if (busy) return false; busy = true; return true }, release() { busy = false } }
}
const id = /^[a-f\d]{24}$/i
const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const date = (v: unknown): v is string => typeof v === 'string' && Number.isFinite(Date.parse(v))
const validId = (v: unknown): v is string => typeof v === 'string' && id.test(v)
const invalid = (): never => { throw new ApiError('The Hostel Services response is invalid.', { status: 502 }) }
const parseService = (v: unknown): HostelService => {
  if (!record(v) || !validId(v._id) || !validId(v.hostelId) || typeof v.name !== 'string' || typeof v.description !== 'string'
    || !serviceCategories.includes(v.category as ServiceCategory) || !['Available', 'Unavailable'].includes(String(v.availability))
    || typeof v.opensAt !== 'string' || typeof v.closesAt !== 'string' || v.currency !== 'PKR'
    || !(v.pricePaisa === null || (Number.isSafeInteger(v.pricePaisa) && Number(v.pricePaisa) >= 0))
    || !date(v.createdAt) || !date(v.updatedAt)) return invalid()
  return v as HostelService
}
const parseRequest = (v: unknown): ServiceRequest => {
  if (!record(v) || !validId(v._id) || !validId(v.studentId) || !validId(v.serviceId) || typeof v.description !== 'string'
    || !requestStatuses.includes(v.status as ServiceStatus) || !date(v.requestedAt) || !date(v.createdAt) || !date(v.updatedAt)
    || !Array.isArray(v.statusHistory) || !v.statusHistory.every(h => record(h) && requestStatuses.includes(h.status as ServiceStatus)
      && validId(h.actorId) && date(h.at) && (h.reason == null || typeof h.reason === 'string'))) return invalid()
  return v as ServiceRequest
}
const parsePage = <T>(v: unknown, parse: (item: unknown) => T): Page<T> => {
  if (!record(v) || v.success !== true || !Array.isArray(v.data) || !Number.isSafeInteger(v.page) || Number(v.page) < 1
    || !Number.isSafeInteger(v.limit) || Number(v.limit) < 1 || Number(v.limit) > 100 || !Number.isSafeInteger(v.total) || Number(v.total) < 0) return invalid()
  return { data: v.data.map(parse), page: Number(v.page), limit: Number(v.limit), total: Number(v.total) }
}
const mutation = <T>(v: unknown, parse: (item: unknown) => T): T => {
  if (!record(v) || v.success !== true) return invalid()
  return parse(v.data)
}
const assertId = (value: string) => { if (!validId(value)) throw new ApiError('A valid ID is required.', { status: 400 }) }
const queryString = (query: Record<string, string | number | undefined>) => {
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries(query)) if (value !== undefined && value !== '') params.set(key, String(value))
  return params.toString()
}
const send = (path: string, method: string, body?: unknown) => request(path, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }, API_BASE)
export const hostelServicesApi = {
  async list(query: { page?: number; limit?: number; hostelId?: string } = {}) {
    return parsePage(await request('/hostel-services?' + queryString(query), undefined, API_BASE), parseService)
  },
  async create(input: ServiceInput) { return mutation(await send('/hostel-services', 'POST', input), parseService) },
  async edit(serviceId: string, input: Partial<Omit<ServiceInput, 'hostelId'>>) {
    assertId(serviceId)
    return mutation(await send('/hostel-services/' + serviceId, 'PATCH', input), parseService)
  },
}
export const serviceRequestsApi = {
  async list(query: RequestFilters = {}) {
    return parsePage(await request('/service-requests?' + queryString(query), undefined, API_BASE), parseRequest)
  },
  async submit(serviceId: string, description: string) {
    assertId(serviceId)
    if (!validServiceText(description, 4000)) throw new ApiError('Enter a valid request description.', { status: 400 })
    return mutation(await send('/service-requests', 'POST', { serviceId, description: description.trim() }), parseRequest)
  },
  async act(requestId: string, action: 'cancel' | 'approve' | 'reject' | 'start' | 'complete', reason?: string) {
    assertId(requestId)
    if (action === 'reject' && !validServiceText(reason ?? '', 1000)) throw new ApiError('A valid rejection reason is required.', { status: 400 })
    return mutation(await send('/service-requests/' + requestId + '/' + action, 'POST', action === 'reject' ? { reason: reason!.trim() } : undefined), parseRequest)
  },
}
