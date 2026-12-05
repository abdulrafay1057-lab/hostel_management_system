import { useCallback, useEffect, useState } from 'react'
import { activityApi, type ActivityItem } from '../lib/api'
import { Alert, Button, Card, EmptyState, PageHeader, Spinner } from '../components/ui'

const formatDate = (value?: string) => {
  if (!value) return 'Time unavailable'
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? 'Time unavailable' : date.toLocaleString()
}

export default function Activity() {
  const [items, setItems] = useState<ActivityItem[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  const load = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      setItems(await activityApi.list(100))
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Activity history could not be loaded.')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => { void load() }, [load])

  return (
    <>
      <PageHeader title="Activity History" description="Recent administrative and operational actions." />
      <Card pad={false}>
        {loading ? <Spinner label="Loading activity history" /> : error ? (
          <div className="p-5"><Alert tone="error" title="Activity history could not be loaded" action={<Button size="sm" variant="secondary" onClick={() => void load()}>Retry</Button>}>{error}</Alert></div>
        ) : items.length === 0 ? (
          <EmptyState icon="info" title="No activity recorded yet">Important actions will appear here when they occur.</EmptyState>
        ) : (
          <ol className="divide-y divide-line">
            {items.map((item, index) => (
              <li key={item._id ?? `${item.createdAt ?? 'legacy'}-${index}`} className="flex gap-4 px-5 py-4">
                <span className={`mt-1.5 size-2.5 shrink-0 rounded-full ${item.tone === 'red' ? 'bg-red-500' : item.tone === 'green' ? 'bg-emerald-500' : item.tone === 'amber' ? 'bg-amber-500' : item.tone === 'slate' ? 'bg-slate-400' : 'bg-brand-500'}`} />
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-semibold">{item.text}</p>
                  <p className="mt-1 text-xs text-muted">
                    {[item.actorName, item.actorRole, item.action?.replace(/\./g, ' ')].filter(Boolean).join(' · ') || 'Legacy activity'}
                  </p>
                  {(item.resourceType || item.resourceId) && <p className="mt-1 text-xs text-muted">Resource: {[item.resourceType, item.resourceId].filter(Boolean).join(' · ')}</p>}
                </div>
                <time className="shrink-0 text-right text-xs text-muted">{formatDate(item.createdAt)}</time>
              </li>
            ))}
          </ol>
        )}
      </Card>
    </>
  )
}
