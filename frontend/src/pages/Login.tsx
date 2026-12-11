import { useState } from 'react'
import { Alert, Button, Card, Field, Icon, Input } from '../components/ui'
import { useAuth } from '../lib/auth-context'
import { isLoginPasswordValid, isNewPasswordValid } from '../lib/password'

export default function Login() {
  const { login, register } = useAuth()
  const [mode, setMode] = useState<'login' | 'register'>('login')
  const [registrationCode, setRegistrationCode] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    setErr('')
    if (!email.trim() || !password) {
      setErr('Please enter your email and password.')
      return
    }
    if (mode === 'register' && !registrationCode.trim()) {
      setErr('Please enter your one-time registration code.')
      return
    }
    if (mode === 'register' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
      setErr('Please enter a valid email address.')
      return
    }
    if (mode === 'register' && !isNewPasswordValid(password)) {
      setErr('New passwords must contain 15 to 128 characters.')
      return
    }
    if (mode === 'login' && !isLoginPasswordValid(password)) {
      setErr('Enter a password of up to 1024 characters.')
      return
    }
    setBusy(true)
    try {
      if (mode === 'login') {
        await login(email.trim(), password)
      } else {
        await register(registrationCode.trim(), email.trim(), password)
      }
    } catch (e: any) {
      setErr(e.message || 'Authentication failed.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-canvas p-4">
      <div className="w-full max-w-md space-y-6">
        <div className="flex flex-col items-center text-center">
          <span className="grid size-14 place-items-center rounded-2xl bg-brand-700 text-white shadow-md">
            <Icon name="home" className="size-8" />
          </span>
          <h1 className="mt-4 text-2xl font-extrabold tracking-tight text-ink">QAU HMS</h1>
          <p className="mt-1 text-sm text-muted">Quaid-i-Azam University Hostel Management System</p>
          <nav className="mt-3 flex gap-4 text-sm font-semibold text-brand-700" aria-label="Public application links">
            <a href="#/apply">Apply for accommodation</a>
            <a href="#/track-application">Track application</a>
          </nav>
        </div>

        <Card>
          <div role="tablist" className="mb-5 grid grid-cols-2 rounded-lg bg-canvas p-1">
            {(['login', 'register'] as const).map((m) => (
              <button
                key={m}
                type="button"
                role="tab"
                aria-selected={mode === m}
                onClick={() => { setMode(m); setErr('') }}
                className={`h-9 rounded-md text-sm font-semibold transition-colors ${mode === m ? 'bg-white text-brand-700 shadow-sm' : 'text-muted'}`}
              >
                {m === 'login' ? 'Sign in' : 'Create account'}
              </button>
            ))}
          </div>

          {err && <div className="mb-4"><Alert tone="error" onClose={() => setErr('')}>{err}</Alert></div>}

          <form onSubmit={submit} noValidate className="space-y-4">
            {mode === 'register' && (
              <Field label="One-time registration code" required hint="Use the code issued by your hostel administrator.">
                {(p) => <Input {...p} autoComplete="one-time-code" value={registrationCode} onChange={(e) => setRegistrationCode(e.target.value)} placeholder="Enter your registration code" />}
              </Field>
            )}
            <Field label="Email address" required>
              {(p) => <Input {...p} type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="admin@harborhms.edu" />}
            </Field>
            <Field label="Password" required hint={mode === 'register' ? '15 to 128 characters' : 'Existing passwords are supported; maximum 1024 characters.'}>
              {(p) => <Input {...p} type="password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="••••••••" />}
            </Field>
            <Button type="submit" disabled={busy} className="w-full">
              {busy ? 'Please wait…' : mode === 'login' ? 'Sign in' : 'Create account'}
            </Button>
          </form>

        </Card>
      </div>
    </div>
  )
}
