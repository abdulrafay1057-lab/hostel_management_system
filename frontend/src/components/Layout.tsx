import { useState, type ReactNode } from 'react'
import { Icon } from './ui'
import { go } from '../lib/router'

const nav = [
  { to: '/', label: 'Dashboard', icon: 'dashboard' },
  { to: '/students', label: 'Students', icon: 'users' },
  { to: '/rooms', label: 'Rooms & Beds', icon: 'bed', soon: true },
  { to: '/payments', label: 'Payments', icon: 'card', soon: true },
  { to: '/maintenance', label: 'Maintenance', icon: 'wrench', soon: true },
  { to: '/checkin', label: 'Check-in / out', icon: 'door', soon: true },
]

const active = (path: string, to: string) => (to === '/' ? path === '/' : path === to || path.startsWith(to + '/'))

function titleFor(path: string) {
  if (path === '/students/new') return 'Add student'
  if (path.endsWith('/edit')) return 'Edit student'
  if (path.startsWith('/students/')) return 'Student profile'
  return nav.find((n) => active(path, n.to))?.label ?? 'Not found'
}

function Nav({ path, onNavigate }: { path: string; onNavigate?: () => void }) {
  return (
    <nav aria-label="Main" className="flex flex-col gap-1">
      {nav.map((n) => {
        const on = active(path, n.to)
        return (
          <a key={n.to} href={'#' + n.to} onClick={onNavigate} aria-current={on ? 'page' : undefined}
            className={`flex h-11 items-center gap-3 rounded-lg px-3 text-sm font-semibold transition-colors ${on ? 'bg-white text-brand-900' : 'text-brand-100 hover:bg-white/10'}`}>
            <Icon name={n.icon} className="size-5" />
            <span className="flex-1">{n.label}</span>
            {n.soon && <span className={`rounded-full px-1.5 py-0.5 text-[10px] font-bold uppercase ${on ? 'bg-amber-100 text-amber-800' : 'bg-white/15 text-brand-100'}`}>Soon</span>}
          </a>
        )
      })}
    </nav>
  )
}

function Brand() {
  return (
    <a href="#/" className="flex items-center gap-3 px-1 text-white">
      <span className="grid size-10 place-items-center rounded-xl bg-white text-brand-700"><Icon name="home" className="size-6" /></span>
      <span className="leading-tight">
        <span className="block text-base font-extrabold">Harbor HMS</span>
        <span className="block text-xs text-brand-200">Hostel management</span>
      </span>
    </a>
  )
}

export function Layout({ path, children }: { path: string; children: ReactNode }) {
  const [open, setOpen] = useState(false)
  const [q, setQ] = useState('')
  const [bell, setBell] = useState(false)
  const submit = (e: React.FormEvent) => {
    e.preventDefault()
    go('/students' + (q ? '?q=' + encodeURIComponent(q) : ''))
  }
  return (
    <div className="min-h-screen lg:pl-64">
      <aside className="fixed inset-y-0 left-0 hidden w-64 flex-col gap-8 bg-brand-900 p-4 lg:flex">
        <Brand />
        <Nav path={path} />
        <p className="mt-auto rounded-lg bg-white/10 p-3 text-xs text-brand-100">Items marked <b>Soon</b> are previews with sample data.</p>
      </aside>

      {open && (
        <div className="fixed inset-0 z-40 lg:hidden">
          <div className="absolute inset-0 bg-ink/50" onClick={() => setOpen(false)} />
          <aside className="absolute inset-y-0 left-0 flex w-72 max-w-[85%] flex-col gap-8 bg-brand-900 p-4">
            <div className="flex items-center justify-between">
              <Brand />
              <button aria-label="Close menu" onClick={() => setOpen(false)} className="rounded-lg p-2 text-white hover:bg-white/10"><Icon name="close" /></button>
            </div>
            <Nav path={path} onNavigate={() => setOpen(false)} />
          </aside>
        </div>
      )}

      <header className="sticky top-0 z-30 flex h-16 items-center gap-3 border-b border-line bg-white/90 px-4 backdrop-blur sm:px-6">
        <button aria-label="Open menu" onClick={() => setOpen(true)} className="rounded-lg p-2 hover:bg-canvas lg:hidden"><Icon name="menu" /></button>
        <p className="min-w-0 truncate text-base font-bold sm:text-lg lg:w-48">{titleFor(path.split('?')[0])}</p>
        <form onSubmit={submit} role="search" className="relative ml-auto hidden max-w-md flex-1 sm:block">
          <label className="sr-only" htmlFor="gsearch">Search students</label>
          <Icon name="search" className="pointer-events-none absolute left-3 top-1/2 size-5 -translate-y-1/2 text-muted" />
          <input id="gsearch" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search students by name, reg. no., room" className="h-10 w-full rounded-lg border border-line bg-canvas pl-10 pr-3 text-sm focus:border-brand-500 focus:bg-white" />
        </form>
        <div className="relative ml-auto sm:ml-0">
          <button aria-label="Notifications" aria-expanded={bell} onClick={() => setBell(!bell)} className="relative rounded-lg p-2 text-muted hover:bg-canvas">
            <Icon name="bell" />
            <span className="absolute right-1.5 top-1.5 size-2.5 rounded-full border-2 border-white bg-red-500" />
          </button>
          {bell && (
            <div className="absolute right-0 top-12 w-72 rounded-xl border border-line bg-white p-4 text-sm shadow-xl">
              <p className="font-bold">Notifications</p>
              <p className="mt-1 text-muted">Sample alerts: 2 overdue payments and 1 high-priority maintenance request. Live notifications are coming soon.</p>
            </div>
          )}
        </div>
        <div className="flex items-center gap-3 border-l border-line pl-3">
          <span className="grid size-9 place-items-center rounded-full bg-brand-100 text-sm font-bold text-brand-700">WS</span>
          <span className="hidden leading-tight md:block">
            <span className="block text-sm font-bold">Warden Staff</span>
            <span className="block text-xs text-muted">Front desk</span>
          </span>
        </div>
      </header>

      <main className="mx-auto max-w-7xl space-y-6 p-4 sm:p-6">{children}</main>
    </div>
  )
}
