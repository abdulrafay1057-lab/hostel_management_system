import { useEffect, useId, useRef, type ReactNode, type ButtonHTMLAttributes, type InputHTMLAttributes, type SelectHTMLAttributes, type TextareaHTMLAttributes } from 'react'

const paths: Record<string, string> = {
  dashboard: 'M3 13h8V3H3v10zm0 8h8v-6H3v6zm10 0h8V11h-8v10zm0-18v6h8V3h-8z',
  users: 'M16 11a4 4 0 1 0-4-4 4 4 0 0 0 4 4zM8 11a3 3 0 1 0-3-3 3 3 0 0 0 3 3zm8 2c-2.7 0-8 1.3-8 4v2h16v-2c0-2.7-5.3-4-8-4zM8 13c-.3 0-.6 0-1 .1C5.2 13.4 1 14.5 1 17v2h5v-2c0-1.5.8-2.800 2-3.800A9 9 0 0 0 8 13z',
  bed: 'M3 7v13h2v-3h14v3h2v-8a4 4 0 0 0-4-4h-8v5H5V7H3zm5 3a2 2 0 1 0 0 .01z',
  card: 'M20 4H4a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V6a2 2 0 0 0-2-2zm0 14H4v-6h16v6zm0-10H4V6h16v2z',
  wrench: 'M22.700 19l-9.100-9.100c.9-2.300.4-5-1.500-6.900-2-2-5-2.400-7.400-1.300L9 6 6 9 1.600 4.700C.4 7.100.9 10.100 2.900 12.100c1.900 1.900 4.600 2.400 6.900 1.500l9.100 9.100c.4.400 1 .4 1.400 0l2.300-2.300c.5-.4.5-1.100.1-1.400z',
  door: 'M14 2H6a2 2 0 0 0-2 2v16h2V4h8v16h-2v2h4V4a2 2 0 0 0-2-2zm-3 10a1 1 0 1 0 1 1 1 1 0 0 0-1-1zM2 20h20v2H2z',
  bell: 'M12 22a2 2 0 0 0 2-2h-4a2 2 0 0 0 2 2zm6-6v-5c0-3.100-1.600-5.600-4.500-6.300V4a1.500 1.500 0 0 0-3 0v.7C7.600 5.400 6 7.900 6 11v5l-2 2v1h16v-1l-2-2z',
  search: 'M15.500 14h-.8l-.3-.3A6.500 6.500 0 1 0 14 15.500l.3.3v.8l5 5 1.500-1.500-5-5zm-6 0a4.500 4.500 0 1 1 4.500-4.500A4.500 4.500 0 0 1 9.500 14z',
  plus: 'M19 13h-6v6h-2v-6H5v-2h6V5h2v6h6v2z',
  eye: 'M12 5C7 5 2.700 8.100 1 12.500 2.700 16.900 7 20 12 20s9.300-3.100 11-7.500C21.300 8.100 17 5 12 5zm0 12.500a5 5 0 1 1 5-5 5 5 0 0 1-5 5zm0-8a3 3 0 1 0 3 3 3 3 0 0 0-3-3z',
  edit: 'M3 17.250V21h3.750L17.810 9.940l-3.750-3.750L3 17.250zM20.710 7.040a1 1 0 0 0 0-1.410l-2.340-2.340a1 1 0 0 0-1.410 0l-1.830 1.830 3.750 3.750 1.830-1.830z',
  trash: 'M6 19a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2V7H6v12zM19 4h-3.500l-1-1h-5l-1 1H5v2h14V4z',
  menu: 'M3 18h18v-2H3v2zm0-5h18v-2H3v2zm0-7v2h18V6H3z',
  close: 'M19 6.410 17.590 5 12 10.590 6.410 5 5 6.410 10.590 12 5 17.590 6.410 19 12 13.410 17.590 19 19 17.590 13.410 12z',
  check: 'M9 16.200 4.800 12l-1.400 1.400L9 19 21 7l-1.400-1.400z',
  alert: 'M1 21h22L12 2 1 21zm12-3h-2v-2h2v2zm0-4h-2v-4h2v4z',
  info: 'M12 2a10 10 0 1 0 10 10A10 10 0 0 0 12 2zm1 15h-2v-6h2v6zm0-8h-2V7h2v2z',
  back: 'M20 11H7.830l5.590-5.590L12 4l-8 8 8 8 1.410-1.410L7.830 13H20v-2z',
  mail: 'M20 4H4a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V6a2 2 0 0 0-2-2zm0 4-8 5-8-5V6l8 5 8-5v2z',
  phone: 'M6.620 10.790a15.150 15.150 0 0 0 6.590 6.590l2.200-2.200a1 1 0 0 1 1.020-.240 11.400 11.400 0 0 0 3.570.570 1 1 0 0 1 1 1V20a1 1 0 0 1-1 1A17 17 0 0 1 3 4a1 1 0 0 1 1-1h3.500a1 1 0 0 1 1 1 11.400 11.400 0 0 0 .570 3.570 1 1 0 0 1-.250 1.020z',
  refresh: 'M17.650 6.350A8 8 0 1 0 19.730 14h-2.080A6 6 0 1 1 12 6a5.960 5.960 0 0 1 4.220 1.780L13 11h7V4l-2.350 2.350z',
  home: 'M10 20v-6h4v6h5v-8h3L12 3 2 12h3v8z',
}

export function Icon({ name, className = 'size-5' }: { name: keyof typeof paths | string; className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" className={className} aria-hidden="true">
      <path d={paths[name] ?? paths.info} />
    </svg>
  )
}

const cx = (...c: (string | false | undefined)[]) => c.filter(Boolean).join(' ')

export function Button({ variant = 'primary', size = 'md', icon, children, className, ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: 'primary' | 'secondary' | 'danger' | 'ghost'; size?: 'sm' | 'md'; icon?: string }) {
  const v = {
    primary: 'bg-brand-600 text-white hover:bg-brand-700 shadow-sm',
    secondary: 'bg-white text-ink border border-line hover:bg-canvas',
    danger: 'bg-red-600 text-white hover:bg-red-700',
    ghost: 'text-muted hover:bg-black/5 hover:text-ink',
  }[variant]
  return (
    <button {...rest} className={cx('inline-flex items-center justify-center gap-2 rounded-lg font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-50', size === 'sm' ? 'h-9 px-3 text-sm' : 'h-11 px-4 text-sm', v, className)}>
      {icon && <Icon name={icon} className="size-4" />}
      {children}
    </button>
  )
}

export function Card({ title, action, children, className, pad = true }: { title?: string; action?: ReactNode; children: ReactNode; className?: string; pad?: boolean }) {
  return (
    <section className={cx('rounded-2xl border border-line bg-white shadow-[0_1px_2px_rgba(16,24,40,.04)]', className)}>
      {title && (
        <header className="flex items-center justify-between gap-3 px-5 pt-5">
          <h2 className="text-base font-bold">{title}</h2>
          {action}
        </header>
      )}
      <div className={pad ? 'p-5' : ''}>{children}</div>
    </section>
  )
}

const tones: Record<string, string> = {
  green: 'bg-emerald-50 text-emerald-800 ring-emerald-600/20',
  amber: 'bg-amber-50 text-amber-800 ring-amber-600/25',
  red: 'bg-red-50 text-red-800 ring-red-600/20',
  blue: 'bg-sky-50 text-sky-800 ring-sky-600/20',
  slate: 'bg-slate-100 text-slate-700 ring-slate-500/20',
}
const statusTone: Record<string, string> = {
  Available: 'green', Paid: 'green', Resolved: 'green', Assigned: 'blue', 'In progress': 'blue',
  Full: 'slate', Upcoming: 'slate', Low: 'slate', Open: 'amber', Medium: 'amber', Maintenance: 'amber',
  Overdue: 'red', High: 'red', Unassigned: 'amber',
}
export function Badge({ children, tone }: { children: string; tone?: string }) {
  return <span className={cx('inline-flex items-center whitespace-nowrap rounded-full px-2.5 py-0.5 text-xs font-semibold ring-1 ring-inset', tones[tone ?? statusTone[children] ?? 'slate'])}>{children}</span>
}

export function Alert({ tone = 'info', title, children, action, onClose }: { tone?: 'info' | 'success' | 'error' | 'warning'; title?: string; children?: ReactNode; action?: ReactNode; onClose?: () => void }) {
  const t = {
    info: ['bg-sky-50 border-sky-200 text-sky-900', 'info'],
    success: ['bg-emerald-50 border-emerald-200 text-emerald-900', 'check'],
    error: ['bg-red-50 border-red-200 text-red-900', 'alert'],
    warning: ['bg-amber-50 border-amber-200 text-amber-900', 'alert'],
  }[tone]
  return (
    <div role={tone === 'error' ? 'alert' : 'status'} className={cx('flex items-start gap-3 rounded-xl border p-4 text-sm', t[0])}>
      <Icon name={t[1]} className="mt-0.5 size-5 shrink-0" />
      <div className="min-w-0 flex-1">
        {title && <p className="font-bold">{title}</p>}
        {children && <div className={title ? 'mt-0.5 opacity-90' : ''}>{children}</div>}
        {action && <div className="mt-3">{action}</div>}
      </div>
      {onClose && (
        <button onClick={onClose} aria-label="Dismiss" className="rounded p-1 hover:bg-black/5">
          <Icon name="close" className="size-4" />
        </button>
      )}
    </div>
  )
}

export function SampleNotice({ children }: { children?: ReactNode }) {
  return (
    <Alert tone="warning" title="Sample data, backend coming soon">
      {children ?? 'This section shows placeholder information. Its API has not been built yet, so changes are not saved to the database.'}
    </Alert>
  )
}

export function Spinner({ label = 'Loading' }: { label?: string }) {
  return (
    <div role="status" className="flex items-center justify-center gap-3 py-16 text-sm text-muted">
      <span className="size-5 animate-spin rounded-full border-2 border-brand-200 border-t-brand-600" />
      {label}…
    </div>
  )
}

export function EmptyState({ icon = 'users', title, children, action }: { icon?: string; title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center px-6 py-14 text-center">
      <span className="grid size-14 place-items-center rounded-full bg-brand-50 text-brand-600">
        <Icon name={icon} className="size-7" />
      </span>
      <h3 className="mt-4 text-base font-bold">{title}</h3>
      {children && <p className="mt-1 max-w-sm text-sm text-muted">{children}</p>}
      {action && <div className="mt-5">{action}</div>}
    </div>
  )
}

export function PageHeader({ title, description, actions }: { title: string; description?: string; actions?: ReactNode }) {
  return (
    <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
      <div>
        <h1 className="text-2xl font-extrabold tracking-tight">{title}</h1>
        {description && <p className="mt-1 text-sm text-muted">{description}</p>}
      </div>
      {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
    </div>
  )
}

export function StatCard({ label, value, hint, icon, tone = 'brand', sample }: { label: string; value: string; hint?: string; icon: string; tone?: 'brand' | 'amber' | 'red' | 'blue'; sample?: boolean }) {
  const c = { brand: 'bg-brand-50 text-brand-600', amber: 'bg-amber-50 text-amber-700', red: 'bg-red-50 text-red-700', blue: 'bg-sky-50 text-sky-700' }[tone]
  return (
    <div className="rounded-2xl border border-line bg-white p-5">
      <div className="flex items-start justify-between">
        <span className={cx('grid size-10 place-items-center rounded-xl', c)}>
          <Icon name={icon} />
        </span>
        {sample && <span className="rounded-full bg-amber-50 px-2 py-0.5 text-[11px] font-bold uppercase tracking-wide text-amber-800">Sample</span>}
      </div>
      <p className="mt-4 text-3xl font-extrabold tracking-tight">{value}</p>
      <p className="mt-0.5 text-sm font-semibold text-muted">{label}</p>
      {hint && <p className="mt-2 text-xs text-muted">{hint}</p>}
    </div>
  )
}

/* Tables */
export function Table({ children, label }: { children: ReactNode; label: string }) {
  return (
    <div className="overflow-x-auto">
      <table aria-label={label} className="w-full min-w-[640px] text-left text-sm">{children}</table>
    </div>
  )
}
export const Th = ({ children, className }: { children?: ReactNode; className?: string }) => (
  <th scope="col" className={cx('whitespace-nowrap bg-canvas px-4 py-3 text-xs font-bold uppercase tracking-wide text-muted', className)}>{children}</th>
)
export const Td = ({ children, className }: { children?: ReactNode; className?: string }) => <td className={cx('border-t border-line px-4 py-3 align-middle', className)}>{children}</td>

/* Filters */
export function SearchInput({ value, onChange, placeholder, label }: { value: string; onChange: (v: string) => void; placeholder: string; label: string }) {
  return (
    <label className="relative block min-w-0 flex-1">
      <span className="sr-only">{label}</span>
      <Icon name="search" className="pointer-events-none absolute left-3 top-1/2 size-5 -translate-y-1/2 text-muted" />
      <input type="search" value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} className="h-11 w-full rounded-lg border border-line bg-white pl-10 pr-3 text-sm placeholder:text-muted/80 focus:border-brand-500" />
    </label>
  )
}
export function FilterSelect({ value, onChange, label, options }: { value: string; onChange: (v: string) => void; label: string; options: string[] }) {
  return (
    <label className="block">
      <span className="sr-only">{label}</span>
      <select value={value} onChange={(e) => onChange(e.target.value)} className="h-11 w-full rounded-lg border border-line bg-white px-3 text-sm sm:w-48">
        <option value="">{label}: all</option>
        {options.map((o) => <option key={o}>{o}</option>)}
      </select>
    </label>
  )
}

/* Forms */
export function Field({ label, error, hint, required, children }: { label: string; error?: string; hint?: string; required?: boolean; children: (p: { id: string; 'aria-invalid': boolean; 'aria-describedby'?: string }) => ReactNode }) {
  const id = useId()
  const desc = error ? id + '-e' : hint ? id + '-h' : undefined
  return (
    <div>
      <label htmlFor={id} className="mb-1.5 block text-sm font-semibold">
        {label} {required ? <span className="text-red-600" aria-hidden="true">*</span> : <span className="font-normal text-muted">(optional)</span>}
      </label>
      {children({ id, 'aria-invalid': !!error, 'aria-describedby': desc })}
      {error ? <p id={id + '-e'} className="mt-1.5 text-sm font-medium text-red-700">{error}</p> : hint ? <p id={id + '-h'} className="mt-1.5 text-xs text-muted">{hint}</p> : null}
    </div>
  )
}
const control = 'w-full rounded-lg border border-line bg-white px-3 text-sm placeholder:text-muted/70 focus:border-brand-500 aria-[invalid=true]:border-red-500 aria-[invalid=true]:bg-red-50/40'
export const Input = (p: InputHTMLAttributes<HTMLInputElement>) => <input {...p} className={cx(control, 'h-11', p.className)} />
export const Select = (p: SelectHTMLAttributes<HTMLSelectElement>) => <select {...p} className={cx(control, 'h-11', p.className)} />
export const Textarea = (p: TextareaHTMLAttributes<HTMLTextAreaElement>) => <textarea {...p} className={cx(control, 'min-h-24 py-2.5', p.className)} />

/* Dialog */
export function Dialog({ open, onClose, title, children, footer, wide }: { open: boolean; onClose: () => void; title: string; children: ReactNode; footer?: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const d = ref.current
    if (!d) return
    if (open && !d.open) d.showModal()
    if (!open && d.open) d.close()
  }, [open])
  return (
    <dialog ref={ref} onClose={onClose} onClick={(e) => e.target === ref.current && onClose()} aria-label={title} className={cx('m-auto w-[calc(100%-2rem)] rounded-2xl p-0 shadow-2xl backdrop:bg-ink/50', wide ? 'max-w-2xl' : 'max-w-md')}>
      {open && (
        <div>
          <div className="flex items-center justify-between border-b border-line px-5 py-4">
            <h2 className="text-lg font-bold">{title}</h2>
            <button onClick={onClose} aria-label="Close dialog" className="rounded-lg p-1.5 text-muted hover:bg-canvas"><Icon name="close" /></button>
          </div>
          <div className="max-h-[70vh] overflow-y-auto p-5">{children}</div>
          {footer && <div className="flex flex-wrap justify-end gap-2 border-t border-line bg-canvas px-5 py-3">{footer}</div>}
        </div>
      )}
    </dialog>
  )
}

export function Stepper({ steps, current }: { steps: string[]; current: number }) {
  return (
    <ol className="flex items-center gap-2 overflow-x-auto" aria-label="Progress">
      {steps.map((s, i) => (
        <li key={s} aria-current={i === current ? 'step' : undefined} className="flex items-center gap-2 whitespace-nowrap">
          <span className={cx('grid size-7 place-items-center rounded-full text-xs font-bold', i < current ? 'bg-brand-600 text-white' : i === current ? 'bg-brand-100 text-brand-700 ring-2 ring-brand-600' : 'bg-canvas text-muted ring-1 ring-line')}>
            {i < current ? <Icon name="check" className="size-4" /> : i + 1}
          </span>
          <span className={cx('text-sm font-semibold', i === current ? 'text-ink' : 'text-muted')}>{s}</span>
          {i < steps.length - 1 && <span className="mx-1 h-px w-6 bg-line" />}
        </li>
      ))}
    </ol>
  )
}
