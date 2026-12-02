import { useMemo, useState } from 'react'
import { Alert, Badge, Button, Card, Dialog, EmptyState, FilterSelect, PageHeader, SearchInput, Spinner, Table, Td, Th } from '../components/ui'
import { studentsApi, type Student } from '../lib/api'
import { useStudents } from '../lib/students-context'
import { go } from '../lib/router'

export default function Students({ query }: { query: URLSearchParams }) {
  const { students, loading, error, reload, flash, setFlash } = useStudents()
  const [q, setQ] = useState(query.get('q') ?? '')
  const [dept, setDept] = useState('')
  const [room, setRoom] = useState('')
  const [del, setDel] = useState<Student | null>(null)
  const [busy, setBusy] = useState(false)
  const [delErr, setDelErr] = useState('')

  const depts = useMemo(() => [...new Set(students.map((s) => s.department).filter(Boolean))].sort(), [students])
  const rows = students.filter((s) => {
    const t = q.trim().toLowerCase()
    return (
      (!t || [s.name, s.registrationNumber, s.email, s.phone, s.roomNumber].some((v) => v.toLowerCase().includes(t))) &&
      (!dept || s.department === dept) &&
      (!room || (room === 'Assigned' ? !!s.roomNumber : !s.roomNumber))
    )
  })
  const filtered = q || dept || room

  const confirm = async () => {
    if (!del) return
    setBusy(true)
    setDelErr('')
    try {
      await studentsApi.remove(del._id)
      setFlash(`${del.name} was deleted.`)
      setDel(null)
      reload()
    } catch (e) {
      setDelErr((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <PageHeader title="Students" description="Everyone registered at the hostel." actions={<Button icon="plus" onClick={() => go('/students/new')}>Add student</Button>} />
      {flash && <Alert tone="success" onClose={() => setFlash(null)}>{flash}</Alert>}
      <Card pad={false}>
        <div className="flex flex-col gap-3 border-b border-line p-4 sm:flex-row">
          <SearchInput label="Search students" value={q} onChange={setQ} placeholder="Search name, registration no., email, phone or room" />
          <FilterSelect label="Department" value={dept} onChange={setDept} options={depts} />
          <FilterSelect label="Room" value={room} onChange={setRoom} options={['Assigned', 'Unassigned']} />
        </div>
        {loading ? (
          <Spinner label="Loading students" />
        ) : error ? (
          <div className="p-5">
            <Alert tone="error" title="Could not load students" action={<Button size="sm" variant="secondary" icon="refresh" onClick={reload}>Try again</Button>}>{error.message}</Alert>
          </div>
        ) : rows.length === 0 ? (
          filtered ? (
            <EmptyState icon="search" title="No students match your filters" action={<Button variant="secondary" onClick={() => { setQ(''); setDept(''); setRoom('') }}>Clear filters</Button>}>Try a different search term or remove a filter.</EmptyState>
          ) : (
            <EmptyState title="No students yet" action={<Button icon="plus" onClick={() => go('/students/new')}>Add the first student</Button>}>Students you add will appear here.</EmptyState>
          )
        ) : (
          <>
            <Table label="Students">
              <thead><tr><Th>Name</Th><Th>Reg. no.</Th><Th>Email</Th><Th>Phone</Th><Th>Department</Th><Th>Room</Th><Th className="text-right">Actions</Th></tr></thead>
              <tbody>
                {rows.map((s) => (
                  <tr key={s._id} className="hover:bg-canvas/60">
                    <Td><a href={'#/students/' + s._id} className="font-semibold text-brand-700 hover:underline">{s.name}</a></Td>
                    <Td className="font-mono text-xs">{s.registrationNumber}</Td>
                    <Td>{s.email}</Td>
                    <Td className="whitespace-nowrap">{s.phone}</Td>
                    <Td>{s.department}</Td>
                    <Td>{s.roomNumber ? <Badge tone="blue">{s.roomNumber}</Badge> : <Badge tone="amber">Unassigned</Badge>}</Td>
                    <Td>
                      <div className="flex justify-end gap-1">
                        <Button size="sm" variant="ghost" icon="eye" aria-label={`View ${s.name}`} onClick={() => go('/students/' + s._id)} />
                        <Button size="sm" variant="ghost" icon="edit" aria-label={`Edit ${s.name}`} onClick={() => go(`/students/${s._id}/edit`)} />
                        <Button size="sm" variant="ghost" icon="trash" aria-label={`Delete ${s.name}`} className="hover:!bg-red-50 hover:!text-red-700" onClick={() => { setDelErr(''); setDel(s) }} />
                      </div>
                    </Td>
                  </tr>
                ))}
              </tbody>
            </Table>
            <p className="border-t border-line px-4 py-3 text-xs text-muted">Showing {rows.length} of {students.length} students</p>
          </>
        )}
      </Card>
      <Dialog open={!!del} onClose={() => setDel(null)} title="Delete student?"
        footer={<><Button variant="secondary" onClick={() => setDel(null)}>Cancel</Button><Button variant="danger" disabled={busy} onClick={confirm}>{busy ? 'Deleting…' : 'Delete student'}</Button></>}>
        <p className="text-sm">This permanently removes <b>{del?.name}</b> ({del?.registrationNumber}) from the database. This cannot be undone.</p>
        {delErr && <div className="mt-4"><Alert tone="error">{delErr}</Alert></div>}
      </Dialog>
    </>
  )
}
