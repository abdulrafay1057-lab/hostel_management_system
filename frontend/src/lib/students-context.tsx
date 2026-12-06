import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { studentsApi, type Student } from './api'
import { useAuth } from './auth-context'
import { canLoadStudentCollection } from './router'

type Ctx = { students: Student[]; loading: boolean; error: Error | null; reload: () => void; flash: string | null; setFlash: (m: string | null) => void }
const C = createContext<Ctx>(null as never)
export const useStudents = () => useContext(C)

export function StudentsProvider({ children }: { children: ReactNode }) {
  const { user } = useAuth()
  const [students, setStudents] = useState<Student[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<Error | null>(null)
  const [flash, setFlash] = useState<string | null>(null)
  const requestSequence = useRef(0)
  const reload = useCallback(() => {
    const requestId = ++requestSequence.current
    if (!canLoadStudentCollection(user?.role)) {
      setStudents([])
      setLoading(false)
      setError(null)
      return
    }
    setLoading(true)
    setError(null)
    studentsApi.list().then((records) => {
      if (requestSequence.current === requestId) setStudents(records)
    }).catch((requestError) => {
      if (requestSequence.current === requestId) setError(requestError)
    }).finally(() => {
      if (requestSequence.current === requestId) setLoading(false)
    })
  }, [user?.role])
  useEffect(() => {
    reload()
    return () => { requestSequence.current += 1 }
  }, [reload])
  return <C.Provider value={{ students, loading, error, reload, flash, setFlash }}>{children}</C.Provider>
}
