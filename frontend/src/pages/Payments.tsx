import { useCallback, useEffect, useState } from 'react'
import { Alert, Badge, Button, Card, Dialog, EmptyState, Field, FilterSelect, Input, PageHeader, SearchInput, Select, StatCard, Table, Td, Th } from '../components/ui'
import { paymentsApi, type Payment } from '../lib/api'
import { fmtDate, money } from '../lib/sample'
import { useStudents } from '../lib/students-context'
import { useAuth } from '../lib/auth-context'
import { todayInCampusTimeZone } from '../lib/dates'
import { canLoadOperationalRecords } from '../lib/router'
import { studentCollectionView } from '../lib/studentCollectionState'

const today = todayInCampusTimeZone

export default function Payments() {
  const { user } = useAuth()
  const canManage = canLoadOperationalRecords(user?.role)
  const { students, loading: studentsLoading, error: studentsError, reload: reloadStudents } = useStudents()
  const studentCollection = studentCollectionView(students, studentsLoading, studentsError)
  const studentsReady = studentCollection.status === 'ready'
  const [payments, setPayments] = useState<Payment[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [q, setQ] = useState('')
  const [st, setSt] = useState('')
  const [who, setWho] = useState<string | null>(null)
  const [adding, setAdding] = useState(false)
  const [form, setForm] = useState({ studentId: '', description: 'Rent, July', amount: '450', date: today(), status: 'Paid' as Payment['status'] })
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [msg, setMsg] = useState('')

  const load = useCallback(() => {
    setLoading(true)
    setLoadError('')
    paymentsApi.list().then(setPayments).catch((e) => setLoadError(e.message || 'Payments could not be loaded.')).finally(() => setLoading(false))
  }, [])

  useEffect(load, [load])

  const sum = (s: string) => payments.filter((p) => p.status === s).reduce((a, p) => a + p.amount, 0)
  const rows = payments.filter((p) => (!st || p.status === st) && (!q || [p.student, p.reg, p.id, p.description].some((v) => v.toLowerCase().includes(q.toLowerCase()))))
  const hist = payments.filter((p) => p.student === who)

  const markPaid = async (p: Payment) => {
    if (!p._id) return
    setBusy(true)
    try {
      await paymentsApi.updateStatus(p._id, 'Paid')
      setMsg(`Payment ${p.id} marked as Paid.`)
      load()
    } catch (e: any) {
      setErr(e.message)
    } finally {
      setBusy(false)
    }
  }

  const createPayment = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!studentsReady) {
      setErr(studentsLoading ? 'Wait for the Student list to finish loading.' : 'Reload the Student list before recording a payment.')
      return
    }
    const studentObj = studentCollection.records.find((s) => s._id === form.studentId)
    if (!studentObj || !form.description.trim() || !form.amount) {
      setErr('Select a student, description, and amount.')
      return
    }
    setBusy(true)
    setErr('')
    try {
      const created = await paymentsApi.create({
        student: studentObj.name,
        reg: studentObj.registrationNumber,
        description: form.description.trim(),
        amount: Number(form.amount),
        date: form.date,
        status: form.status,
      })
      setMsg(`Payment ${created.id} recorded.`)
      setAdding(false)
      load()
    } catch (e: any) {
      setErr(e.message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <PageHeader
        title={user?.role === 'student' ? 'My Payments' : 'Payments'}
        description={user?.role === 'student' ? 'Your payment history.' : 'Rent and deposits at a glance.'}
        actions={canManage && <Button icon="plus" onClick={() => setAdding(true)}>Record payment</Button>}
      />
      {err && <Alert tone="error" onClose={() => setErr('')}>{err}</Alert>}
      {msg && <Alert tone="success" onClose={() => setMsg('')}>{msg}</Alert>}
      {loading ? <Card><div className="py-8 text-center text-sm text-muted">Loading payment records…</div></Card> : loadError ? <Alert tone="error" title="Payment records could not be loaded" action={<Button size="sm" variant="secondary" onClick={load}>Retry</Button>}>{loadError}</Alert> : <>
      <div className="grid gap-4 sm:grid-cols-3">
        <StatCard label="Paid" value={money(sum('Paid'))} icon="check" />
        <StatCard label="Overdue" value={money(sum('Overdue'))} icon="alert" tone="red" />
        <StatCard label="Upcoming" value={money(sum('Upcoming'))} icon="card" tone="blue" />
      </div>
      <Card pad={false}>
        <div className="flex flex-col gap-3 border-b border-line p-4 sm:flex-row">
          <SearchInput label="Search transactions" value={q} onChange={setQ} placeholder="Search student, reg. no. or transaction ID" />
          <FilterSelect label="Status" value={st} onChange={setSt} options={['Paid', 'Overdue', 'Upcoming']} />
        </div>
        {rows.length === 0 ? (
          payments.length === 0
            ? <EmptyState icon="card" title={user?.role === 'student' ? 'No payment records yet' : 'No transactions yet'}>Payment records will appear here when they are available.</EmptyState>
            : <EmptyState icon="card" title="No transactions match">Try a different search or status.</EmptyState>
        ) : (
          <Table label="Transactions">
            <thead><tr><Th>ID</Th><Th>Student</Th><Th>Description</Th><Th>Date</Th><Th>Amount</Th><Th>Status</Th>{canManage && <Th className="text-right">Actions</Th>}</tr></thead>
            <tbody>
              {rows.map((p) => (
                <tr key={p.id} className="hover:bg-canvas/60">
                  <Td className="font-mono text-xs">{p.id}</Td>
                  <Td><span className="font-semibold">{p.student}</span><span className="block text-xs text-muted">{p.reg}</span></Td>
                  <Td>{p.description}</Td><Td className="whitespace-nowrap">{fmtDate(p.date)}</Td>
                  <Td className="font-semibold">{money(p.amount)}</Td><Td><Badge>{p.status}</Badge></Td>
                  {canManage && <Td className="text-right">
                    <div className="flex justify-end gap-2">
                      {p.status !== 'Paid' && (
                        <Button size="sm" variant="primary" disabled={busy} onClick={() => markPaid(p)}>Mark paid</Button>
                      )}
                      <Button size="sm" variant="secondary" onClick={() => setWho(p.student)}>History</Button>
                    </div>
                  </Td>}
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </Card>
      {canManage && <Dialog open={!!who} onClose={() => setWho(null)} title={`Payment history: ${who}`} footer={<Button onClick={() => setWho(null)}>Close</Button>}>
        <ul className="divide-y divide-line text-sm">
          {hist.map((p) => <li key={p.id} className="flex items-center justify-between gap-3 py-3"><span>{p.description}<span className="block text-xs text-muted">{fmtDate(p.date)} · {p.id}</span></span><span className="flex items-center gap-3 font-semibold">{money(p.amount)}<Badge>{p.status}</Badge></span></li>)}
        </ul>
      </Dialog>}
      {canManage && <Dialog open={adding} onClose={() => setAdding(false)} title="Record payment"
        footer={<><Button variant="secondary" onClick={() => setAdding(false)}>Cancel</Button><Button disabled={busy || !studentsReady || studentCollection.records.length === 0} onClick={createPayment}>{busy ? 'Saving…' : 'Save payment'}</Button></>}>
        <form onSubmit={createPayment} className="space-y-4">
          {studentsLoading && <Alert tone="info" title="Loading Students">The authorized Student list is being loaded.</Alert>}
          {studentsError && <Alert tone="error" title="Student list could not be loaded" action={<Button size="sm" variant="secondary" onClick={reloadStudents}>Retry</Button>}>{studentsError.message}</Alert>}
          {studentsReady && studentCollection.records.length === 0 && <Alert tone="info">Add a Student before recording a payment.</Alert>}
          <Field label="Student" required>
            {(p) => <Select {...p} disabled={!studentsReady || studentCollection.records.length === 0} value={form.studentId} onChange={(e) => setForm({ ...form, studentId: e.target.value })}><option value="">{studentsLoading ? 'Loading Students…' : 'Select a student'}</option>{studentCollection.records.map((s) => <option key={s._id} value={s._id}>{s.name} ({s.registrationNumber})</option>)}</Select>}
          </Field>
          <Field label="Description" required>{(p) => <Input {...p} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} />}</Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Amount (Rs.)" required hint="Pakistani Rupees (PKR).">{(p) => <Input {...p} type="number" min="1" value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} />}</Field>
            <Field label="Date" required>{(p) => <Input {...p} type="date" value={form.date} onChange={(e) => setForm({ ...form, date: e.target.value })} />}</Field>
          </div>
          <Field label="Status" required>{(p) => <Select {...p} value={form.status} onChange={(e) => setForm({ ...form, status: e.target.value as Payment['status'] })}><option>Paid</option><option>Upcoming</option><option>Overdue</option></Select>}</Field>
        </form>
      </Dialog>}
      </>}
    </>
  )
}
