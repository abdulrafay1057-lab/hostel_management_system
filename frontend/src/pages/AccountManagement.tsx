import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { accountsApi, authRoleLabel, type InstitutionalAccount } from '../lib/api'
import { Alert, Badge, Button, Card, Dialog, EmptyState, Field, Input, PageHeader, Select, Spinner, Table, Td, Th } from '../components/ui'
import { useAuth } from '../lib/auth-context'
import { PROVISIONABLE_INSTITUTIONAL_ROLES, acquirePendingAction, institutionalAccountPayload, institutionalRoleDescription, releasePendingAction, validateInstitutionalAccountDraft } from '../lib/institutionalAccounts'

const blank = { name: '', email: '', password: '', role: '' }

export default function AccountManagement() {
  const { user } = useAuth()
  const [accounts, setAccounts] = useState<InstitutionalAccount[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [form, setForm] = useState(blank)
  const [validationError, setValidationError] = useState('')
  const [actionError, setActionError] = useState('')
  const [message, setMessage] = useState('')
  const [creating, setCreating] = useState(false)
  const [disableTarget, setDisableTarget] = useState<InstitutionalAccount | null>(null)
  const [disabling, setDisabling] = useState(false)
  const submitGuard = useRef(false)
  const disableGuard = useRef(false)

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
    const validation = validateInstitutionalAccountDraft(form)
    const payload = institutionalAccountPayload(form)
    if (validation || !payload) {
      setValidationError(validation || 'Select a supported institutional role.')
      return
    }
    if (!acquirePendingAction(submitGuard)) return

    setCreating(true)
    setValidationError('')
    setActionError('')
    setMessage('')
    try {
      await accountsApi.createStaff(payload)
      setMessage(`Account for ${payload.name} (${authRoleLabel(payload.role)}) was created.`)
      setForm(blank)
      await loadAccounts()
    } catch (error) {
      setActionError(error instanceof Error ? error.message : 'Staff account could not be created.')
    } finally {
      releasePendingAction(submitGuard)
      setCreating(false)
    }
  }

  const disableAccount = async () => {
    if (!disableTarget || !acquirePendingAction(disableGuard)) return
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
      releasePendingAction(disableGuard)
      setDisabling(false)
    }
  }

  if (user?.role !== 'admin') {
    return <Alert tone="error" title="Access denied">Only administrators can manage staff accounts.</Alert>
  }

  return (
    <>
      <PageHeader title="Institutional Accounts" description="Create and disable approved institutional accounts. Administrator accounts cannot be created here." />
      {message && <Alert tone="success" onClose={() => setMessage('')}>{message}</Alert>}
      {actionError && <Alert tone="error" onClose={() => setActionError('')}>{actionError}</Alert>}

      <div className="grid gap-6 xl:grid-cols-3">
        <Card title="Create institutional account">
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
            <Field label="Institutional role" required>
              {(props) => (
                <Select {...props} required value={form.role} onChange={(event) => setForm({ ...form, role: event.target.value })}>
                  <option value="">Select a role</option>
                  {PROVISIONABLE_INSTITUTIONAL_ROLES.map((role) => <option key={role} value={role}>{authRoleLabel(role)}</option>)}
                </Select>
              )}
            </Field>
            {form.role && <p className="rounded-lg bg-canvas p-3 text-sm text-muted">{institutionalRoleDescription(form.role)}</p>}
            {validationError && <Alert tone="error">{validationError}</Alert>}
            <Button type="submit" disabled={creating} className="w-full">{creating ? 'Creating…' : 'Create account'}</Button>
          </form>
        </Card>

        <Card title="Staff accounts" pad={false} className="xl:col-span-2">
          {loading ? <Spinner label="Loading staff accounts" /> : loadError ? (
            <div className="p-5"><Alert tone="error" title="Staff accounts could not be loaded" action={<Button size="sm" variant="secondary" onClick={() => void loadAccounts()}>Retry</Button>}>{loadError}</Alert></div>
          ) : accounts.length === 0 ? (
            <EmptyState icon="users" title="No staff accounts">Staff accounts you create will appear here.</EmptyState>
          ) : (
          <Table label="Institutional accounts">
              <thead><tr><Th>Name</Th><Th>Email</Th><Th>Role</Th><Th>Status</Th><Th className="text-right">Actions</Th></tr></thead>
              <tbody>
                {accounts.map((account) => (
                  <tr key={account._id}>
                    <Td className="font-semibold">{account.name}</Td>
                    <Td>{account.email}</Td>
                    <Td><Badge>{authRoleLabel(account.role)}</Badge></Td>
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
