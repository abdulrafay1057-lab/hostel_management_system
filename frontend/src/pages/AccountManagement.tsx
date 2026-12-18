import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { accountsApi, authRoleLabel, INSTITUTIONAL_POSITIONS, isInstitutionalPosition, type InstitutionalAccount, type InstitutionalPosition } from '../lib/api'
import { Alert, Badge, Button, Card, Dialog, EmptyState, Field, Input, PageHeader, Select, Spinner, Table, Td, Th } from '../components/ui'
import { useAuth } from '../lib/auth-context'
import { PROVISIONABLE_INSTITUTIONAL_ROLES, acquirePendingAction, canHaveInstitutionalPosition, canManageInstitutionalPositions, filterAccountsByPosition, institutionalAccountPayload, institutionalPositionLabel, institutionalRoleDescription, releasePendingAction, validateInstitutionalAccountDraft, type InstitutionalAccountDraft } from '../lib/institutionalAccounts'

const blank: InstitutionalAccountDraft = { name: '', email: '', password: '', role: '', institutionalPosition: '' }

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
  const [positionFilter, setPositionFilter] = useState('all')
  const [positionTarget, setPositionTarget] = useState<InstitutionalAccount | null>(null)
  const [position, setPosition] = useState<InstitutionalPosition | ''>('')
  const [updatingPosition, setUpdatingPosition] = useState(false)
  const submitGuard = useRef(false)
  const disableGuard = useRef(false)
  const positionGuard = useRef(false)

  const loadAccounts = useCallback(async () => {
    setLoading(true)
    setLoadError('')
    try {
      const [staff, admins] = await Promise.all([accountsApi.listStaff(), accountsApi.listStaff({ role: 'admin' })])
      setAccounts([...admins, ...staff])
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

  const savePosition = async () => {
    if (!positionTarget || !canManageInstitutionalPositions(user?.role) || !canHaveInstitutionalPosition(positionTarget.role) || !acquirePendingAction(positionGuard)) return
    setUpdatingPosition(true)
    setActionError('')
    setMessage('')
    try {
      await accountsApi.updatePosition(positionTarget._id, position || null)
      setMessage(`Institutional position for ${positionTarget.name} was updated.`)
      setPositionTarget(null)
      await loadAccounts()
    } catch (error) {
      setActionError(error instanceof Error ? error.message : 'Institutional position could not be updated.')
    } finally {
      releasePendingAction(positionGuard)
      setUpdatingPosition(false)
    }
  }

  if (user?.role !== 'admin') {
    return <Alert tone="error" title="Access denied">Only administrators can manage staff accounts.</Alert>
  }

  return (
    <>
      <PageHeader title="Provost" description="Manage institutional accounts and positions. Positions do not change authorization roles." />
      {message && <Alert tone="success" onClose={() => setMessage('')}>{message}</Alert>}
      {actionError && <Alert tone="error" onClose={() => setActionError('')}>{actionError}</Alert>}

      <div className="grid gap-6 xl:grid-cols-3">
        <Card title="Create account">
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
                <Select {...props} required value={form.role} onChange={(event) => setForm({ ...form, role: event.target.value, institutionalPosition: '' })}>
                  <option value="">Select a role</option>
                  {PROVISIONABLE_INSTITUTIONAL_ROLES.map((role) => <option key={role} value={role}>{authRoleLabel(role)}</option>)}
                </Select>
              )}
            </Field>
            {form.role && <p className="rounded-lg bg-canvas p-3 text-sm text-muted">{institutionalRoleDescription(form.role)}</p>}
            {canHaveInstitutionalPosition(form.role) && <Field label="Institutional position" hint="Optional. Positions do not grant permissions.">
              {(props) => <Select {...props} value={form.institutionalPosition || ''} onChange={(event) => setForm({ ...form, institutionalPosition: isInstitutionalPosition(event.target.value) ? event.target.value : '' })}>
                <option value="">Unassigned</option>
                {INSTITUTIONAL_POSITIONS.map((item) => <option key={item} value={item}>{item}</option>)}
              </Select>}
            </Field>}
            {validationError && <Alert tone="error">{validationError}</Alert>}
            <Button type="submit" disabled={creating} className="w-full">{creating ? 'Creating…' : 'Create account'}</Button>
          </form>
        </Card>

        <Card title="Provost accounts" pad={false} className="xl:col-span-2">
          <div className="p-4">
            <Field label="Filter by institutional position">
              {(props) => <Select {...props} value={positionFilter} onChange={(event) => setPositionFilter(event.target.value)}>
                <option value="all">All positions</option><option value="Unassigned">Unassigned</option>
                {INSTITUTIONAL_POSITIONS.map((item) => <option key={item} value={item}>{item}</option>)}
              </Select>}
            </Field>
          </div>
          {loading ? <Spinner label="Loading staff accounts" /> : loadError ? (
            <div className="p-5"><Alert tone="error" title="Staff accounts could not be loaded" action={<Button size="sm" variant="secondary" onClick={() => void loadAccounts()}>Retry</Button>}>{loadError}</Alert></div>
          ) : filterAccountsByPosition(accounts, positionFilter).length === 0 ? (
            <EmptyState icon="users" title="No staff accounts">Staff accounts you create will appear here.</EmptyState>
          ) : (
          <Table label="Provost accounts">
              <thead><tr><Th>Name</Th><Th>Email</Th><Th>Authorization role</Th><Th>Institutional position</Th><Th>Status</Th><Th className="text-right">Actions</Th></tr></thead>
              <tbody>
                {filterAccountsByPosition(accounts, positionFilter).map((account) => (
                  <tr key={account._id}>
                    <Td className="font-semibold">{account.name}</Td>
                    <Td>{account.email}</Td>
                    <Td><Badge>{authRoleLabel(account.role)}</Badge></Td>
                    <Td>{institutionalPositionLabel(account.institutionalPosition)}</Td>
                    <Td><Badge tone={account.isActive ? 'green' : 'slate'}>{account.isActive ? 'Active' : 'Disabled'}</Badge></Td>
                    <Td className="text-right"><div className="flex flex-wrap justify-end gap-2">
                      {canManageInstitutionalPositions(user?.role) && canHaveInstitutionalPosition(account.role) && <Button size="sm" variant="secondary" onClick={() => { setActionError(''); setPosition(account.institutionalPosition || ''); setPositionTarget(account) }}>Edit position</Button>}
                      {account.isActive && account.role !== 'admin' && <Button size="sm" variant="danger" disabled={disabling} onClick={() => { setActionError(''); setDisableTarget(account) }}>Disable</Button>}
                    </div></Td>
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
      <Dialog open={!!positionTarget} onClose={() => { if (!updatingPosition) setPositionTarget(null) }} title="Edit institutional position"
        footer={<><Button variant="secondary" disabled={updatingPosition} onClick={() => setPositionTarget(null)}>Cancel</Button><Button disabled={updatingPosition} onClick={() => void savePosition()}>{updatingPosition ? 'Saving…' : 'Save position'}</Button></>}>
        <p className="mb-4 text-sm">{positionTarget?.name} · {authRoleLabel(positionTarget?.role)}</p>
        <Field label="Institutional position">
          {(props) => <Select {...props} value={position} disabled={updatingPosition} onChange={(event) => setPosition(isInstitutionalPosition(event.target.value) ? event.target.value : '')}>
            <option value="">Unassigned</option>
            {INSTITUTIONAL_POSITIONS.map((item) => <option key={item} value={item}>{item}</option>)}
          </Select>}
        </Field>
        {actionError && <div className="mt-3"><Alert tone="error">{actionError}</Alert></div>}
      </Dialog>
    </>
  )
}
