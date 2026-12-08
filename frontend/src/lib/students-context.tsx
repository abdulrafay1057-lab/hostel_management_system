import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { studentsApi, type Student } from './api'
import { useAuth } from './auth-context'
import { canLoadStudentCollection } from './router'

type Ctx = { students: Student[]; loading: boolean; error: Error | null; reload: () => void; refresh: () => Promise<void>; flash: string | null; setFlash: (m: string | null) => void }
const C = createContext<Ctx>(null as never)
export const useStudents = () => useContext(C)

export function StudentsProvider({ children }: { children: ReactNode }) {
  const { user } = useAuth()
  const [students, setStudents] = useState<Student[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<Error | null>(null)
  const [flash, setFlash] = useState<string | null>(null)
  const requestSequence = useRef(0)
  const refresh = useCallback(async () => {
    const requestId = ++requestSequence.current
    if (!canLoadStudentCollection(user?.role)) {
      setStudents([])
      setLoading(false)
      setError(null)
      return
    }
    setLoading(true)
    setError(null)
    try {
      const records = await studentsApi.list()
      if (requestSequence.current === requestId) setStudents(records)
      if (requestSequence.current === requestId) setError(null)
    } catch (requestError) {
      if (requestSequence.current === requestId) setError(requestError instanceof Error ? requestError : new Error('Student records could not be refreshed.'))
      throw requestError
    } finally {
      if (requestSequence.current === requestId) setLoading(false)
    }
  }, [user?.role])
  const reload = useCallback(() => { void refresh().catch(() => {}) }, [refresh])
  useEffect(() => {
    void refresh().catch(() => {})
    return () => { requestSequence.current += 1 }
  }, [refresh])
  return <C.Provider value={{ students, loading, error, reload, refresh, flash, setFlash }}>{children}</C.Provider>
}
