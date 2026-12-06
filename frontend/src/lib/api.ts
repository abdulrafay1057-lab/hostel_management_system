const DEFAULT_API_BASE_URL = 'http://localhost:5000/api'

export const normalizeApiBaseUrl = (configuredUrl?: string) => {
  const configured = configuredUrl?.trim()
  const base = (configured || DEFAULT_API_BASE_URL).replace(/\/+$/, '')
  const withoutApiSuffix = base.replace(/(?:\/api)+$/i, '')
  return withoutApiSuffix ? `${withoutApiSuffix}/api` : DEFAULT_API_BASE_URL
}

const configuredApiBaseUrl = typeof import.meta.env === 'undefined' ? undefined : import.meta.env.VITE_API_BASE_URL
export const API_BASE = normalizeApiBaseUrl(configuredApiBaseUrl)
export const API_URL = `${API_BASE}/students`

const TOKEN_KEY = 'hms_auth_token'
type UnauthorizedHandler = () => void
let unauthorizedHandler: UnauthorizedHandler | null = null
let notifiedUnauthorizedToken: string | null = null

export const getToken = () => localStorage.getItem(TOKEN_KEY)
export const setToken = (t: string | null) => {
  if (t) {
    localStorage.setItem(TOKEN_KEY, t)
    notifiedUnauthorizedToken = null
  }
  else localStorage.removeItem(TOKEN_KEY)
}

export const registerUnauthorizedHandler = (handler: UnauthorizedHandler) => {
  unauthorizedHandler = handler
  return () => {
    if (unauthorizedHandler === handler) unauthorizedHandler = null
  }
}

export type AuthUser = {
  _id: string
  name: string
  email: string
  role: 'admin' | 'warden' | 'staff' | 'office_staff' | 'student' | 'security_staff' | 'university_management'
  studentId?: string
}

export type StaffAccount = {
  _id: string
  name: string
  email: string
  role: 'staff'
  isActive: boolean
  createdAt?: string
}

export type CheckInRecord = {
  _id: string
  studentId?: string
  allotmentId?: string | null
  bedId?: string | null
  studentName: string
  type: 'checkin' | 'checkout'
  date: string
  roomNumber: string
  bed?: string
  idDocument?: string
  condition?: string
  notes?: string
  createdAt?: string
}

export type Student = {
  _id: string
  name: string
  registrationNumber: string
  email: string
  phone: string
  department: string
  roomNumber: string
  isArchived?: boolean
  archivedAt?: string | null
}
export type StudentInput = Omit<Student, '_id' | 'isArchived' | 'archivedAt'>
export type StudentContactInput =
  | (Pick<Student, 'email'> & Partial<Pick<Student, 'phone'>>)
  | (Pick<Student, 'phone'> & Partial<Pick<Student, 'email'>>)

export type Room = {
  _id: string
  hostelId: string
  number: string
  type: 'Single' | 'Double' | 'Triple' | 'Dorm'
  floor: number
  capacity: number
  occupied: number
  unavailable: number
  status: 'Available' | 'Full' | 'Maintenance' | 'Archived'
  occupants?: string[]
  archivedAt?: string | null
  assignmentResolution?: 'verified' | 'legacy-unresolved'
  assignedBed?: Pick<Bed, '_id' | 'label' | 'state'> | null
}

export type Hostel = {
  _id: string
  code: string
  name: string
  address: string
  status: 'Active' | 'Inactive' | 'Archived'
  archivedAt?: string | null
  createdAt?: string
  updatedAt?: string
}

export type Bed = {
  _id: string
  roomId: string
  label: string
  state: 'Available' | 'Occupied' | 'Maintenance' | 'Unverified'
  allocatable?: boolean
}

export type RoomBedInventory = {
  beds: Bed[]
  unresolvedAssignments: number
  allocationBlockedByUnresolved: boolean
}

export type Allotment = {
  _id: string
  studentId: string
  student: { _id: string; name: string; registrationNumber: string } | null
  hostel?: { _id: string; name: string; code: string } | null
  room: { _id: string; number: string; hostelId: string } | null
  bed: { _id: string; label: string; state: Bed['state'] } | null
  status: 'active' | 'released' | 'transferred' | 'cancelled'
  assignmentResolution: 'verified' | 'legacy-unresolved'
  assignedAt?: string | null
  resolvedAt?: string | null
  releasedAt?: string | null
  academicSession?: string | null
}

export type Payment = {
  _id?: string
  studentId?: string
  id: string
  student: string
  reg: string
  description: string
  amount: number
  date: string
  status: 'Paid' | 'Overdue' | 'Upcoming'
}

export type Ticket = {
  _id?: string
  id: string
  room: string
  issue: string
  priority: 'High' | 'Medium' | 'Low'
  date: string
  status: 'Open' | 'In progress' | 'Resolved' | 'Cancelled'
  notes?: string
}

export type ActivityItem = {
  _id?: string
  text: string
  tone: 'brand' | 'green' | 'amber' | 'slate' | 'red'
  actorId?: string
  actorName?: string
  actorRole?: AuthUser['role']
  action?: string
  resourceType?: string
  resourceId?: string
  createdAt?: string
}

export class ApiError extends Error {
  field?: 'registrationNumber' | 'email'
  network: boolean
  status?: number
  constructor(message: string, opts: { field?: 'registrationNumber' | 'email'; network?: boolean; status?: number } = {}) {
    super(message)
    this.field = opts.field
    this.network = !!opts.network
    this.status = opts.status
  }
}

function normalizeStudent(r: any): Student {
  return {
    _id: String(r._id ?? r.id),
    name: r.name ?? r.fullName ?? '',
    registrationNumber: r.registrationNumber ?? r.regNo ?? r.registration_number ?? r.regNumber ?? '',
    email: r.email ?? '',
    phone: r.phone ?? r.phoneNumber ?? '',
    department: r.department ?? '',
    roomNumber: r.roomNumber ?? r.room ?? '',
    isArchived: !!r.isArchived,
    archivedAt: r.archivedAt ?? null,
  }
}

function normalizePayment(p: any): Payment {
  return {
    _id: p._id ? String(p._id) : undefined,
    studentId: p.studentId ? String(p.studentId) : undefined,
    id: p.transactionId ?? p.id ?? '',
    student: p.student ?? '',
    reg: p.reg ?? '',
    description: p.description ?? '',
    amount: Number(p.amount ?? 0),
    date: p.date ?? '',
    status: p.status ?? 'Upcoming',
  }
}

function normalizeTicket(t: any): Ticket {
  return {
    _id: t._id ? String(t._id) : undefined,
    id: t.ticketId ?? t.id ?? '',
    room: t.room ?? '',
    issue: t.issue ?? '',
    priority: t.priority ?? 'Medium',
    date: t.date ?? '',
    status: t.status ?? 'Open',
    notes: t.notes ?? '',
  }
}

async function request(path: string, init?: RequestInit, base = API_URL) {
  let res: Response
  const token = getToken()
  try {
    res = await fetch(base + path, {
      ...init,
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(init?.headers ?? {}),
      },
    })
  } catch {
    throw new ApiError('Cannot reach the backend. Check that it is running and allows requests from this page (CORS).', { network: true })
  }
  if (res.status === 401 && token && getToken() === token && path !== '/auth/login' && path !== '/auth/register' && notifiedUnauthorizedToken !== token) {
    notifiedUnauthorizedToken = token
    setToken(null)
    unauthorizedHandler?.()
  }
  const text = await res.text()
  let body: any = null
  try {
    body = text ? JSON.parse(text) : null
  } catch {
    body = text
  }
  if (!res.ok) throw toError(res.status, body)
  return body
}

function toError(status: number, body: any) {
  const raw = typeof body === 'string' ? body : JSON.stringify(body ?? {})
  const lower = raw.toLowerCase()
  const duplicate = lower.includes('e11000') || lower.includes('duplicate') || lower.includes('already exist') || lower.includes('unique')
  if (duplicate) {
    if (lower.includes('email')) return new ApiError('A student with this email address already exists.', { field: 'email', status })
    if (lower.includes('registration')) return new ApiError('A student with this registration number already exists.', { field: 'registrationNumber', status })
    const message = body && typeof body === 'object' ? body.message || body.error : null
    return new ApiError(typeof message === 'string' ? message : `The server returned a conflict (${status}).`, { status })
  }
  if (status === 404) return new ApiError('Record not found. It may have been deleted.', { status })
  const msg = body && typeof body === 'object' ? body.message || body.error : null
  return new ApiError(typeof msg === 'string' ? msg : `The server returned an error (${status}). Please try again.`, { status })
}

const unwrap = (b: any) => (b && !Array.isArray(b) && typeof b === 'object' && (b.student || b.data) ? b.student ?? b.data : b)

export const studentsApi = {
  async list(): Promise<Student[]> {
    const b = await request('')
    const arr = Array.isArray(b) ? b : Array.isArray(b?.students) ? b.students : Array.isArray(b?.data) ? b.data : []
    return arr.map(normalizeStudent)
  },
  async get(id: string): Promise<Student> {
    return normalizeStudent(unwrap(await request('/' + encodeURIComponent(id))))
  },
  async create(input: StudentInput): Promise<Student> {
    return normalizeStudent(unwrap(await request('', { method: 'POST', body: JSON.stringify(input) })))
  },
  async update(id: string, input: StudentInput | StudentContactInput): Promise<Student> {
    return normalizeStudent(unwrap(await request('/' + encodeURIComponent(id), { method: 'PUT', body: JSON.stringify(input) })))
  },
  async archive(id: string): Promise<{ message: string; data: Student }> {
    return request('/' + encodeURIComponent(id), { method: 'DELETE' })
  },
}

export const roomsApi = {
  async list(options: { hostelId?: string; includeArchived?: boolean } = {}): Promise<Room[]> {
    const params = new URLSearchParams()
    if (options.hostelId) params.set('hostelId', options.hostelId)
    if (options.includeArchived) params.set('includeArchived', 'true')
    const encoded = params.toString()
    const query = encoded ? `?${encoded}` : ''
    const b = await request(`/rooms${query}`, undefined, API_BASE)
    return Array.isArray(b?.data) ? b.data : []
  },
  async create(input: { hostelId: string; number: string; type: Room['type']; floor: number; capacity: number }): Promise<Room> {
    const b = await request('/rooms', { method: 'POST', body: JSON.stringify(input) }, API_BASE)
    return b.data
  },
  async update(id: string, input: Partial<Pick<Room, 'number' | 'type' | 'floor'>>): Promise<Room> {
    const b = await request(`/rooms/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(input) }, API_BASE)
    return b.data
  },
  async archive(id: string): Promise<Room> {
    const b = await request(`/rooms/${encodeURIComponent(id)}/archive`, { method: 'POST' }, API_BASE)
    return b.data
  },
  async assign(roomNumber: string, studentId: string): Promise<{ message: string; data: Room }> {
    return request(`/rooms/${encodeURIComponent(roomNumber)}/assign`, { method: 'POST', body: JSON.stringify({ studentId }) }, API_BASE)
  },
  async blockBed(roomNumber: string): Promise<{ message: string; data: Room }> {
    return request(`/rooms/${encodeURIComponent(roomNumber)}/block`, { method: 'POST' }, API_BASE)
  },
  async releaseBed(roomNumber: string): Promise<{ message: string; data: Room }> {
    return request(`/rooms/${encodeURIComponent(roomNumber)}/release`, { method: 'POST' }, API_BASE)
  },
}

export const hostelsApi = {
  async list(): Promise<Hostel[]> {
    const b = await request('/hostels', undefined, API_BASE)
    return Array.isArray(b?.data) ? b.data : []
  },
  async get(id: string): Promise<Hostel> {
    const b = await request(`/hostels/${encodeURIComponent(id)}`, undefined, API_BASE)
    return b.data
  },
  async create(input: Pick<Hostel, 'code' | 'name'> & Partial<Pick<Hostel, 'address'>>): Promise<Hostel> {
    const b = await request('/hostels', { method: 'POST', body: JSON.stringify(input) }, API_BASE)
    return b.data
  },
  async update(id: string, input: Partial<Pick<Hostel, 'name' | 'address' | 'status'>>): Promise<Hostel> {
    const b = await request(`/hostels/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(input) }, API_BASE)
    return b.data
  },
  async archive(id: string): Promise<Hostel> {
    const b = await request(`/hostels/${encodeURIComponent(id)}/archive`, { method: 'POST' }, API_BASE)
    return b.data
  },
}

export const bedsApi = {
  async listForRoom(roomId: string): Promise<RoomBedInventory> {
    const b = await request(`/beds/rooms/${encodeURIComponent(roomId)}`, undefined, API_BASE)
    return {
      beds: Array.isArray(b?.data) ? b.data : [],
      unresolvedAssignments: Number.isSafeInteger(b?.unresolvedAssignments) ? b.unresolvedAssignments : 0,
      allocationBlockedByUnresolved: b?.allocationBlockedByUnresolved === true,
    }
  },
  async setMaintenance(id: string, state: Extract<Bed['state'], 'Available' | 'Maintenance'>): Promise<Bed> {
    const b = await request(`/beds/${encodeURIComponent(id)}/maintenance`, { method: 'PATCH', body: JSON.stringify({ state }) }, API_BASE)
    return b.data
  },
}

export const allotmentsApi = {
  async listMine(): Promise<Allotment[]> {
    const b = await request('/allotments/me', undefined, API_BASE)
    return Array.isArray(b?.data) ? b.data : []
  },
  async listForStudent(studentId: string): Promise<Allotment[]> {
    const b = await request(`/allotments/students/${encodeURIComponent(studentId)}`, undefined, API_BASE)
    return Array.isArray(b?.data) ? b.data : []
  },
  async allocate(input: { studentId: string; roomId: string; bedId: string; academicSession?: string | null }): Promise<Allotment> {
    const b = await request('/allotments', { method: 'POST', body: JSON.stringify(input) }, API_BASE)
    return b.data
  },
  async release(id: string, reason?: string): Promise<Allotment> {
    const b = await request(`/allotments/${encodeURIComponent(id)}/release`, {
      method: 'POST',
      ...(reason ? { body: JSON.stringify({ reason }) } : {}),
    }, API_BASE)
    return b.data
  },
  async transfer(id: string, input: { roomId: string; bedId: string; academicSession?: string | null }): Promise<Allotment> {
    const b = await request(`/allotments/${encodeURIComponent(id)}/transfer`, { method: 'POST', body: JSON.stringify(input) }, API_BASE)
    return b.data
  },
  async resolveLegacy(id: string, bedId: string): Promise<Allotment> {
    const b = await request(`/allotments/${encodeURIComponent(id)}/resolve-legacy`, { method: 'POST', body: JSON.stringify({ bedId }) }, API_BASE)
    return b.data
  },
}

export const authApi = {
  async login(email: string, password: string): Promise<{ token: string; user: AuthUser }> {
    return request('/auth/login', { method: 'POST', body: JSON.stringify({ email, password }) }, API_BASE)
  },
  async register(input: { registrationCode: string; email: string; password: string }): Promise<{ token: string; user: AuthUser }> {
    return request('/auth/register', { method: 'POST', body: JSON.stringify(input) }, API_BASE)
  },
  async me(): Promise<{ user: AuthUser }> {
    return request('/auth/me', undefined, API_BASE)
  },
  async issueRegistrationCode(studentId: string): Promise<{ success: true; registrationCode: string; expiresAt: string; student: Pick<Student, '_id' | 'name' | 'email'> }> {
    return request(`/auth/registration-codes/${encodeURIComponent(studentId)}`, { method: 'POST' }, API_BASE)
  },
}

export const accountsApi = {
  async listStaff(): Promise<StaffAccount[]> {
    const b = await request('/accounts/staff', undefined, API_BASE)
    return Array.isArray(b?.data) ? b.data : []
  },
  async createStaff(input: { name: string; email: string; password: string }): Promise<StaffAccount> {
    const b = await request('/accounts/staff', { method: 'POST', body: JSON.stringify(input) }, API_BASE)
    return b.data
  },
  async disableStaff(id: string): Promise<StaffAccount> {
    const b = await request(`/accounts/staff/${encodeURIComponent(id)}/disable`, { method: 'PATCH' }, API_BASE)
    return b.data
  },
}

export const checkInApi = {
  async list(): Promise<CheckInRecord[]> {
    const b = await request('/checkin', undefined, API_BASE)
    return Array.isArray(b?.data) ? b.data : []
  },
  async checkIn(input: { studentId: string; date: string; idDocument: string; roomNumber: string; bedId: string; notes: string }): Promise<{ message: string; data: CheckInRecord }> {
    return request('/checkin/in', { method: 'POST', body: JSON.stringify(input) }, API_BASE)
  },
  async checkOut(input: { studentId: string; date: string; keysReturned: boolean; condition: string; notes: string }): Promise<{ message: string; data: CheckInRecord }> {
    return request('/checkin/out', { method: 'POST', body: JSON.stringify(input) }, API_BASE)
  },
}

export const paymentsApi = {
  async list(): Promise<Payment[]> {
    const b = await request('/payments', undefined, API_BASE)
    return (Array.isArray(b?.data) ? b.data : []).map(normalizePayment)
  },
  async create(input: { student: string; reg: string; description: string; amount: number; date: string; status: Payment['status'] }): Promise<Payment> {
    const b = await request('/payments', { method: 'POST', body: JSON.stringify(input) }, API_BASE)
    return normalizePayment(b.data)
  },
  async updateStatus(id: string, status: Payment['status']): Promise<Payment> {
    const b = await request(`/payments/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify({ status }) }, API_BASE)
    return normalizePayment(b.data)
  },
}

export const maintenanceApi = {
  async list(): Promise<Ticket[]> {
    const b = await request('/maintenance', undefined, API_BASE)
    return (Array.isArray(b?.data) ? b.data : []).map(normalizeTicket)
  },
  async create(input: { room: string; issue: string; priority: Ticket['priority']; notes?: string }): Promise<Ticket> {
    const b = await request('/maintenance', { method: 'POST', body: JSON.stringify(input) }, API_BASE)
    return normalizeTicket(b.data)
  },
  async createForStudent(input: { room: string; issue: string; notes?: string }): Promise<Ticket> {
    const b = await request('/maintenance', { method: 'POST', body: JSON.stringify(input) }, API_BASE)
    return normalizeTicket(b.data)
  },
  async update(id: string, input: Partial<Ticket>): Promise<Ticket> {
    const b = await request(`/maintenance/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify(input) }, API_BASE)
    return normalizeTicket(b.data)
  },
  async cancel(id: string): Promise<Ticket> {
    const b = await request(`/maintenance/${encodeURIComponent(id)}/cancel`, { method: 'PATCH' }, API_BASE)
    return normalizeTicket(b.data)
  },
}

export const activityApi = {
  async list(limit = 50): Promise<ActivityItem[]> {
    const b = await request(`/activity?limit=${encodeURIComponent(String(limit))}`, undefined, API_BASE)
    return Array.isArray(b?.data) ? b.data : []
  },
}
