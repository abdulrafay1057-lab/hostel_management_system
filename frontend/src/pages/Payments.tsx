import { useState } from 'react'
import { Badge, Button, Card, Dialog, EmptyState, FilterSelect, PageHeader, SampleNotice, SearchInput, StatCard, Table, Td, Th } from '../components/ui'
import { fmtDate, money, samplePayments } from '../lib/sample'

export default function Payments() {
  const [q, setQ] = useState('')
  const [st, setSt] = useState('')
  const [who, setWho] = useState<string | null>(null)
  const sum = (s: string) => samplePayments.filter((p) => p.status === s).reduce((a, p) => a + p.amount, 0)
  const rows = samplePayments.filter((p) => (!st || p.status === st) && (!q || [p.student, p.reg, p.id, p.description].some((v) => v.toLowerCase().includes(q.toLowerCase()))))
  const hist = samplePayments.filter((p) => p.student === who)

  return (
    <>
      <PageHeader title="Payments" description="Rent and deposits at a glance." />
      <SampleNotice>Payments are not connected to a backend yet. Names and amounts are placeholders.</SampleNotice>
      <div className="grid gap-4 sm:grid-cols-3">
        <StatCard label="Paid" value={money(sum('Paid'))} icon="check" sample />
        <StatCard label="Overdue" value={money(sum('Overdue'))} icon="alert" tone="red" sample />
        <StatCard label="Upcoming" value={money(sum('Upcoming'))} icon="card" tone="blue" sample />
      </div>
      <Card pad={false}>
        <div className="flex flex-col gap-3 border-b border-line p-4 sm:flex-row">
          <SearchInput label="Search transactions" value={q} onChange={setQ} placeholder="Search student, reg. no. or transaction ID" />
          <FilterSelect label="Status" value={st} onChange={setSt} options={['Paid', 'Overdue', 'Upcoming']} />
        </div>
        {rows.length === 0 ? <EmptyState icon="card" title="No transactions found">Try a different search or status.</EmptyState> : (
          <Table label="Transactions">
            <thead><tr><Th>ID</Th><Th>Student</Th><Th>Description</Th><Th>Date</Th><Th>Amount</Th><Th>Status</Th><Th className="text-right">History</Th></tr></thead>
            <tbody>
              {rows.map((p) => (
                <tr key={p.id} className="hover:bg-canvas/60">
                  <Td className="font-mono text-xs">{p.id}</Td>
                  <Td><span className="font-semibold">{p.student}</span><span className="block text-xs text-muted">{p.reg}</span></Td>
                  <Td>{p.description}</Td><Td className="whitespace-nowrap">{fmtDate(p.date)}</Td>
                  <Td className="font-semibold">{money(p.amount)}</Td><Td><Badge>{p.status}</Badge></Td>
                  <Td className="text-right"><Button size="sm" variant="secondary" onClick={() => setWho(p.student)}>View</Button></Td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </Card>
      <Dialog open={!!who} onClose={() => setWho(null)} title={`Payment history: ${who}`} footer={<Button onClick={() => setWho(null)}>Close</Button>}>
        <ul className="divide-y divide-line text-sm">
          {hist.map((p) => <li key={p.id} className="flex items-center justify-between gap-3 py-3"><span>{p.description}<span className="block text-xs text-muted">{fmtDate(p.date)} · {p.id}</span></span><span className="flex items-center gap-3 font-semibold">{money(p.amount)}<Badge>{p.status}</Badge></span></li>)}
        </ul>
        <p className="mt-3 text-xs text-muted">Sample history.</p>
      </Dialog>
    </>
  )
}
