export const API_URL = 'http://localhost:5000/api/students'

export type Student = {
  _id: string
  name: string
  registrationNumber: string
  email: string
  phone: string
  department: string
  roomNumber: string
}
export type StudentInput = Omit<Student, '_id'>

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

// Accept common key variants so the UI tolerates small schema naming differences.
function normalize(r: any): Student {
  return {
    _id: String(r._id ?? r.id),
    name: r.name ?? r.fullName ?? '',
    registrationNumber: r.registrationNumber ?? r.regNo ?? r.registration_number ?? r.regNumber ?? '',
    email: r.email ?? '',
    phone: r.phone ?? r.phoneNumber ?? '',
    department: r.department ?? '',
    roomNumber: r.roomNumber ?? r.room ?? '',
  }
}

async function request(path: string, init?: RequestInit) {
  let res: Response
  try {
    res = await fetch(API_URL + path, {
      ...init,
      headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) },
    })
  } catch {
    throw new ApiError('Cannot reach the server at http://localhost:5000. Check that the backend is running and allows requests from this page (CORS).', { network: true })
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
  const duplicate = status === 409 || lower.includes('e11000') || lower.includes('duplicate') || lower.includes('already exist') || lower.includes('unique')
  if (duplicate) {
    if (lower.includes('email')) return new ApiError('A student with this email address already exists.', { field: 'email', status })
    if (lower.includes('reg')) return new ApiError('A student with this registration number already exists.', { field: 'registrationNumber', status })
    return new ApiError('This registration number or email is already in use.', { status })
  }
  if (status === 404) return new ApiError('Student not found. They may have been deleted.', { status })
  const msg = body && typeof body === 'object' ? body.message || body.error : null
  return new ApiError(typeof msg === 'string' ? msg : `The server returned an error (${status}). Please try again.`, { status })
}

const unwrap = (b: any) => (b && !Array.isArray(b) && typeof b === 'object' && (b.student || b.data) ? b.student ?? b.data : b)

export const studentsApi = {
  async list(): Promise<Student[]> {
    const b = await request('')
    const arr = Array.isArray(b) ? b : Array.isArray(b?.students) ? b.students : Array.isArray(b?.data) ? b.data : []
    return arr.map(normalize)
  },
  async get(id: string): Promise<Student> {
    return normalize(unwrap(await request('/' + encodeURIComponent(id))))
  },
  async create(input: StudentInput): Promise<Student> {
    return normalize(unwrap(await request('', { method: 'POST', body: JSON.stringify(input) })))
  },
  async update(id: string, input: StudentInput): Promise<Student> {
    return normalize(unwrap(await request('/' + encodeURIComponent(id), { method: 'PUT', body: JSON.stringify(input) })))
  },
  async remove(id: string): Promise<void> {
    await request('/' + encodeURIComponent(id), { method: 'DELETE' })
  },
}
