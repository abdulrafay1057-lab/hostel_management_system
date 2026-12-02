import { useEffect, useState } from 'react'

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
