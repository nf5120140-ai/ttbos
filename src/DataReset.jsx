// ============================================================
// איפוס נתוני מכירות דרך הממשק (מנהל בלבד)
// מחיקה "רכה" עם תווית — אפשר לשחזר מכאן
// ============================================================
import { useMemo, useState } from 'react'
import { list, saveMany } from './db.js'
import { Field, toast, confirmDlg, useVersion, fmtDT } from './ui.jsx'

const GROUPS = [
  { key: 'sales', label: 'מכירות (כולל ביטולים והחזרות)', kinds: ['sale'] },
  { key: 'payments', label: 'תשלומי אשראי (נדרים)', kinds: ['payment'] },
  { key: 'drawer', label: 'פתיחות מגירה', kinds: ['kevent'] },
  { key: 'counts', label: 'ספירות קופה', kinds: ['count'] },
]

// חצות של התאריך שנבחר, בשעון המקומי → ISO
const startOfDay = (d) => new Date(d + 'T00:00:00').toISOString()

export function DataReset({ storeName }) {
  const v = useVersion()
  const [date, setDate] = useState('')
  const [on, setOn] = useState({ sales: true, payments: true, drawer: true, counts: true })

  const kinds = GROUPS.filter((g) => on[g.key]).flatMap((g) => g.kinds)
  const cutoff = date ? startOfDay(date) : null
  const toDelete = useMemo(() => {
    if (!cutoff) return []
    return kinds.flatMap((k) => list(k).filter((r) => r.createdAt && r.createdAt < cutoff).map((r) => [k, r]))
  }, [cutoff, kinds.join(), v])
  const counts = useMemo(() => {
    const c = {}
    for (const [k] of toDelete) c[k] = (c[k] || 0) + 1
    return c
  }, [toDelete])

  // איפוסים קודמים שאפשר לשחזר
  const batches = useMemo(() => {
    const m = new Map()
    for (const g of GROUPS)
      for (const k of g.kinds)
        for (const r of list(k, true))
          if (r.deleted && r.resetBatch) {
            const b = m.get(r.resetBatch) || { id: r.resetBatch, at: r.resetAt || r.updatedAt, n: 0, before: r.resetBefore }
            b.n++
            m.set(r.resetBatch, b)
          }
    return [...m.values()].sort((a, b) => (a.at < b.at ? 1 : -1))
  }, [v])

  async function run() {
    if (!toDelete.length) return toast('אין מה למחוק בתאריך הזה', 'err')
    const shown = new Date(cutoff).toLocaleDateString('he-IL')
    const ok = await confirmDlg(
      `⚠ איפוס נתונים בחנות: ${storeName || 'החנות הזו'}\n\nיימחקו ${toDelete.length} רשומות מלפני ${shown}:\n` +
        GROUPS.filter((g) => on[g.key])
          .map((g) => `• ${g.label}: ${g.kinds.reduce((s, k) => s + (counts[k] || 0), 0)}`)
          .join('\n') +
        `\n\nמוצרים, מלאי, לקוחות ויתרות ארנק לא משתנים.\nאפשר לשחזר אחר כך מאותו מקום.`,
      '🧹 מחק',
      'ביטול',
    )
    if (!ok) return
    const batch = 'ui-' + Date.now()
    const at = new Date().toISOString()
    saveMany(toDelete.map(([k, r]) => [k, { ...r, deleted: true, resetBatch: batch, resetAt: at, resetBefore: cutoff }]))
    toast(`✓ נמחקו ${toDelete.length} רשומות`)
    setDate('')
  }

  async function restore(b) {
    if (!(await confirmDlg(`לשחזר ${b.n} רשומות שנמחקו באיפוס מ-${fmtDT(b.at)}?`, '↩ שחזר', 'ביטול', 'primary'))) return
    const rows = []
    for (const g of GROUPS)
      for (const k of g.kinds)
        for (const r of list(k, true))
          if (r.deleted && r.resetBatch === b.id) {
            const { resetBatch, resetAt, resetBefore, ...rest } = r
            rows.push([k, { ...rest, deleted: false }])
          }
    saveMany(rows)
    toast(`✓ שוחזרו ${rows.length} רשומות`)
  }

  return (
    <div className="card">
      <h3>🧹 איפוס נתוני מכירות</h3>
      <p className="muted">
        מוחק נתוני דוגמה / ניסיון מהדוחות, בחנות <b>{storeName || 'הזו'}</b> בלבד. מוצרים, מלאי, לקוחות ויתרות ארנק לא משתנים.
      </p>
      <Field label="למחוק את כל מה שלפני התאריך (התאריך עצמו נשאר)">
        <input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
      </Field>
      {GROUPS.map((g) => (
        <label key={g.key} className="row gap-s" style={{ margin: '4px 0' }}>
          <input type="checkbox" style={{ width: 'auto' }} checked={on[g.key]} onChange={(e) => setOn({ ...on, [g.key]: e.target.checked })} />
          {g.label}
          {cutoff && <span className="muted small">({g.kinds.reduce((s, k) => s + (counts[k] || 0), 0)})</span>}
        </label>
      ))}
      <button className="btn danger" disabled={!toDelete.length} onClick={run} style={{ marginTop: 8 }}>
        🧹 מחק {toDelete.length ? `${toDelete.length} רשומות` : ''}
      </button>

      {batches.length > 0 && (
        <div style={{ marginTop: 14 }}>
          <b>איפוסים קודמים — אפשר לשחזר:</b>
          {batches.map((b) => (
            <div key={b.id} className="row space" style={{ padding: '6px 0', borderBottom: '1px solid #eee' }}>
              <span>
                {b.at ? fmtDT(b.at) : ''} · {b.n} רשומות{b.before ? ` (מלפני ${new Date(b.before).toLocaleDateString('he-IL')})` : ''}
              </span>
              <button className="btn small" onClick={() => restore(b)}>
                ↩ שחזר
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
