import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react'
import { studentsApi, type Student } from './api'

type Ctx = { students: Student[]; loading: boolean; error: Error | null; reload: () => void; flash: string | null; setFlash: (m: string | null) => void }
const C = createContext<Ctx>(null as never)
export const useStudents = () => useContext(C)

export function StudentsProvider({ children }: { children: ReactNode }) {
  const [students, setStudents] = useState<Student[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<Error | null>(null)
  const [flash, setFlash] = useState<string | null>(null)
  const reload = useCallback(() => {
    setLoading(true)
    setError(null)
    studentsApi.list().then(setStudents).catch(setError).finally(() => setLoading(false))
  }, [])
  useEffect(reload, [reload])
  return <C.Provider value={{ students, loading, error, reload, flash, setFlash }}>{children}</C.Provider>
}
