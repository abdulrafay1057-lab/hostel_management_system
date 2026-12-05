import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react'
import { studentsApi, type Student } from './api'
import { useAuth } from './auth-context'

type Ctx = { students: Student[]; loading: boolean; error: Error | null; reload: () => void; flash: string | null; setFlash: (m: string | null) => void }
const C = createContext<Ctx>(null as never)
export const useStudents = () => useContext(C)

export function StudentsProvider({ children }: { children: ReactNode }) {
  const { user } = useAuth()
  const [students, setStudents] = useState<Student[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<Error | null>(null)
  const [flash, setFlash] = useState<string | null>(null)
  const reload = useCallback(() => {
    if (user?.role === 'student') {
      setStudents([])
      setLoading(false)
      setError(null)
      return
    }
    setLoading(true)
    setError(null)
    studentsApi.list().then(setStudents).catch(setError).finally(() => setLoading(false))
  }, [user?.role])
  useEffect(reload, [reload])
  return <C.Provider value={{ students, loading, error, reload, flash, setFlash }}>{children}</C.Provider>
}
