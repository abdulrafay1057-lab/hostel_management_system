import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { accountsApi, type StaffAccount } from '../lib/api'
import { Alert, Badge, Button, Card, Dialog, EmptyState, Field, Input, PageHeader, Spinner, Table, Td, Th } from '../components/ui'
import { useAuth } from '../lib/auth-context'
import { isNewPasswordValid } from '../lib/password'

const blank = { name: '', email: '', password: '' }

export default function AccountManagement() {
  const { user } = useAuth()
  const [accounts, setAccounts] = useState<StaffAccount[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [form, setForm] = useState(blank)
  const [validationError, setValidationError] = useState('')
  const [actionError, setActionError] = useState('')
  const [message, setMessage] = useState('')
  const [creating, setCreating] = useState(false)
  const [disableTarget, setDisableTarget] = useState<StaffAccount | null>(null)
  const [disabling, setDisabling] = useState(false)
  const submitGuard = useRef(false)

  const loadAccounts = useCallback(async () => {
    setLoading(true)
    setLoadError('')
    try {
      setAccounts(await accountsApi.listStaff())
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : 'Staff accounts could not be loaded.')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => { void loadAccounts() }, [loadAccounts])

  const createAccount = async (event: FormEvent) => {
    event.preventDefault()
    if (submitGuard.current) return
    const name = form.name.trim()
    const email = form.email.trim()
    if (!name || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !isNewPasswordValid(form.password)) {
      setValidationError('Enter a name, valid email address, and password with 15 to 128 characters.')
      return
    }

    submitGuard.current = true
    setCreating(true)
    setValidationError('')
    setActionError('')
    setMessage('')
    try {
      await accountsApi.createStaff({ name, email, password: form.password })
      setMessage(`Staff account for ${name} was created.`)
      setForm(blank)
      await loadAccounts()
    } catch (error) {
      setActionError(error instanceof Error ? error.message : 'Staff account could not be created.')
    } finally {
      submitGuard.current = false
      setCreating(false)
    }
  }

  const disableAccount = async () => {
    if (!disableTarget || disabling) return
    setDisabling(true)
    setActionError('')
    setMessage('')
    try {
      await accountsApi.disableStaff(disableTarget._id)
      setMessage(`${disableTarget.name}'s account was disabled.`)
      setDisableTarget(null)
      await loadAccounts()
    } catch (error) {
      setActionError(error instanceof Error ? error.message : 'Staff account could not be disabled.')
    } finally {
      setDisabling(false)
    }
  }

  if (user?.role !== 'admin') {
    return <Alert tone="error" title="Access denied">Only administrators can manage staff accounts.</Alert>
  }

  return (
    <>
      <PageHeader title="Staff Accounts" description="Create and disable staff access. Administrator accounts cannot be created here." />
      {message && <Alert tone="success" onClose={() => setMessage('')}>{message}</Alert>}
      {actionError && <Alert tone="error" onClose={() => setActionError('')}>{actionError}</Alert>}

      <div className="grid gap-6 xl:grid-cols-3">
        <Card title="Create staff account">
          <form onSubmit={createAccount} className="mt-4 space-y-4" noValidate>
            <Field label="Name" required>
              {(props) => <Input {...props} value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} autoComplete="name" />}
            </Field>
            <Field label="Email" required>
              {(props) => <Input {...props} type="email" value={form.email} onChange={(event) => setForm({ ...form, email: event.target.value })} autoComplete="email" />}
            </Field>
            <Field label="Temporary password" required hint="15 to 128 characters.">
              {(props) => <Input {...props} type="password" value={form.password} onChange={(event) => setForm({ ...form, password: event.target.value })} autoComplete="new-password" />}
            </Field>
            {validationError && <Alert tone="error">{validationError}</Alert>}
            <Button type="submit" disabled={creating} className="w-full">{creating ? 'Creating…' : 'Create staff account'}</Button>
          </form>
        </Card>

        <Card title="Staff accounts" pad={false} className="xl:col-span-2">
          {loading ? <Spinner label="Loading staff accounts" /> : loadError ? (
            <div className="p-5"><Alert tone="error" title="Staff accounts could not be loaded" action={<Button size="sm" variant="secondary" onClick={() => void loadAccounts()}>Retry</Button>}>{loadError}</Alert></div>
          ) : accounts.length === 0 ? (
            <EmptyState icon="users" title="No staff accounts">Staff accounts you create will appear here.</EmptyState>
          ) : (
            <Table label="Staff accounts">
              <thead><tr><Th>Name</Th><Th>Email</Th><Th>Role</Th><Th>Status</Th><Th className="text-right">Actions</Th></tr></thead>
              <tbody>
                {accounts.map((account) => (
                  <tr key={account._id}>
                    <Td className="font-semibold">{account.name}</Td>
                    <Td>{account.email}</Td>
                    <Td><Badge>Staff</Badge></Td>
                    <Td><Badge tone={account.isActive ? 'green' : 'slate'}>{account.isActive ? 'Active' : 'Disabled'}</Badge></Td>
                    <Td className="text-right">{account.isActive && <Button size="sm" variant="danger" disabled={disabling} onClick={() => { setActionError(''); setDisableTarget(account) }}>Disable</Button>}</Td>
                  </tr>
                ))}
              </tbody>
            </Table>
          )}
        </Card>
      </div>

      <Dialog open={!!disableTarget} onClose={() => { if (!disabling) setDisableTarget(null) }} title="Disable staff account?"
        footer={<><Button variant="secondary" disabled={disabling} onClick={() => setDisableTarget(null)}>Cancel</Button><Button variant="danger" disabled={disabling} onClick={() => void disableAccount()}>{disabling ? 'Disabling…' : 'Disable account'}</Button></>}>
        <p className="text-sm">{disableTarget?.name} will no longer be able to sign in. Their account and historical records will remain intact.</p>
      </Dialog>
    </>
  )
}
