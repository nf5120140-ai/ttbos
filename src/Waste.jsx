// ============================================================
// תתבוס — פחת (מוצר שהתפוצץ / נפל / פג תוקף) ולקיחה ללא תשלום ע"י עובדים
// כל פעולה נרשמת כתנועת מלאי קבועה עם: מי, מתי, סיבה, הערה ועלות ליחידה ברגע הדיווח.
// פחת — כל מוכר. לקיחה ללא תשלום — רק באישור מנהל (קוד מנהל בקופה).
// כמות גדולה מהמלאי — חסימה עם אזהרה, והניסיון נרשם ביומן.
// ============================================================
import { useMemo, useState } from 'react'
import { list, get, stockOf, productHasCode, productCodes, hashPin, round2, audit, reportWaste, freeTake, wasteReasons, setSetting, WASTE_REASONS } from './db.js'
import { useScanTarget } from './scan.js'
import { useVersion, money, fmtDT, toast, Modal, Field, Empty, ProductThumb, downloadFile, toCsv } from './ui.jsx'

// ---------- בחירת מוצר: ברקוד או חיפוש חופשי ----------
function ProductSearch({ value, onPick }) {
  const [q, setQ] = useState('')
  const products = useMemo(() => list('product').filter((p) => p.active !== false), [])
  const s = q.trim().toLowerCase()
  const shown = s ? products.filter((p) => p.name.toLowerCase().includes(s) || productCodes(p).some((c) => c.includes(s))).slice(0, 8) : []
  function byCode(code) {
    const p = products.find((x) => productHasCode(x, String(code).trim()))
    if (p) {
      onPick(p)
      setQ('')
      return true
    }
    toast('לא נמצא מוצר עם ברקוד ' + code, 'err')
    return false
  }
  useScanTarget((code) => byCode(code), true, 1)
  if (value)
    return (
      <div className="row gap-s" style={{ alignItems: 'center' }}>
        <ProductThumb p={value} size={40} />
        <div className="grow">
          <b>{value.name}</b>
          <div className="muted small">
            במלאי: {stockOf(value.id)} · עלות ליחידה: {Number(value.cost) ? money(value.cost) : 'לא הוגדרה'}
          </div>
        </div>
        <button className="btn small" onClick={() => onPick(null)}>
          החלף
        </button>
      </div>
    )
  return (
    <div>
      <input
        autoFocus
        placeholder="סרוק ברקוד או הקלד שם מוצר"
        value={q}
        onChange={(e) => setQ(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== 'Enter' || !q.trim()) return
          e.preventDefault()
          const exact = products.find((p) => productHasCode(p, q.trim()))
          if (exact) {
            onPick(exact)
            setQ('')
          } else if (shown.length === 1) {
            onPick(shown[0])
            setQ('')
          } else if (/^\d{6,}$/.test(q.trim())) byCode(q)
        }}
      />
      {shown.length > 0 && (
        <div className="pick-list">
          {shown.map((p) => (
            <button key={p.id} className="pick" onClick={() => (onPick(p), setQ(''))}>
              <span>
                <b>{p.name}</b> <small className="muted">{p.barcode}</small>
              </span>
              <span className="muted">מלאי {stockOf(p.id)}</span>
            </button>
          ))}
        </div>
      )}
      {s && !shown.length && <p className="muted small">לא נמצא</p>}
    </div>
  )
}

function checkQty(p, qty, user, action) {
  const n = Number(qty)
  if (!(n > 0) || !Number.isFinite(n)) return 'כמות לא תקינה'
  const st = stockOf(p.id)
  if (n > st) {
    audit('stockout_blocked', { op: action, productId: p.id, productName: p.name, qty: n, stock: st }, user.id)
    return `אי אפשר: הכמות (${n}) גדולה מהמלאי במערכת (${st}). אם המלאי לא נכון — יש לעדכן ספירה אצל המנהל. הניסיון נרשם.`
  }
  return ''
}

// ---------- דיווח פחת ----------
export function WasteModal({ user, onClose }) {
  const [p, setP] = useState(null)
  const [qty, setQty] = useState('1')
  const [reason, setReason] = useState('')
  const [note, setNote] = useState('')
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)
  const reasons = wasteReasons()
  const missing = !p ? 'מוצר' : !(Number(qty) > 0) ? 'כמות' : !reason ? 'סיבה' : !note.trim() ? 'הערה — מתי ואיך זה קרה' : ''
  function ok() {
    if (busy) return
    setErr('')
    if (missing) return toast('חסר: ' + missing, 'err')
    const bad = checkQty(p, qty, user, 'waste')
    if (bad) return setErr(bad)
    setBusy(true)
    reportWaste({ productId: p.id, qty: Number(qty), wasteReason: reason, note, userId: user.id })
    toast(`🗑 נרשם פחת: ${p.name} ×${qty}`)
    onClose()
  }
  return (
    <Modal title="🗑 דיווח פחת" onClose={onClose} small>
      <Field label="מוצר">
        <ProductSearch value={p} onPick={(x) => (setP(x), setErr(''))} />
      </Field>
      {p && (
        <>
          <Field label="כמות שנפסדה">
            <input type="number" inputMode="numeric" min="1" value={qty} onChange={(e) => setQty(e.target.value)} required />
          </Field>
          <Field label="סיבה (חובה)">
            <div className="seg wrap">
              {reasons.map((r) => (
                <button key={r} type="button" className={reason === r ? 'on' : ''} onClick={() => setReason(r)}>
                  {r}
                </button>
              ))}
            </div>
          </Field>
          <Field label="הערה (חובה) — מתי ואיך זה קרה">
            <input value={note} onChange={(e) => setNote(e.target.value)} required placeholder="למשל: הבקבוק התפוצץ במקרר בבוקר" />
          </Field>
          {Number(p.cost) > 0 && Number(qty) > 0 && <p className="muted small">הפסד: {money(round2(Number(p.cost) * Number(qty)))}</p>}
        </>
      )}
      {err && <div className="err">{err}</div>}
      <button className="btn primary big" style={{ width: '100%' }} disabled={busy || !p} onClick={ok}>
        ✓ אישור — הוצא מהמלאי
      </button>
    </Modal>
  )
}

// ---------- לקיחה ללא תשלום (אישור מנהל) ----------
export function FreeTakeModal({ user, onClose }) {
  const [p, setP] = useState(null)
  const [qty, setQty] = useState('1')
  const [takenBy, setTakenBy] = useState('')
  const [note, setNote] = useState('')
  const [mgrId, setMgrId] = useState('')
  const [pin, setPin] = useState('')
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)
  const users = list('user').filter((u) => u.active !== false)
  const managers = users.filter((u) => u.role === 'manager')
  const isMgr = user.role === 'manager'
  const missing = !p ? 'מוצר' : !(Number(qty) > 0) ? 'כמות' : !takenBy ? 'מי לקח' : !note.trim() ? 'סיבה / הערה' : !isMgr && (!mgrId || !pin) ? 'אישור מנהל' : ''
  function ok() {
    if (busy) return
    setErr('')
    if (missing) return toast('חסר: ' + missing, 'err')
    let approvedBy = null
    let method = ''
    if (isMgr) {
      approvedBy = user.id
      method = 'logged_in'
    } else {
      const m = get('user', mgrId)
      if (!m || m.role !== 'manager' || hashPin(pin) !== m.pinHash) {
        audit('free_take_denied', { productId: p.id, productName: p.name, qty: Number(qty), takenBy, managerId: mgrId }, user.id)
        setPin('')
        return setErr('קוד מנהל שגוי — הפעולה לא בוצעה (נרשם)')
      }
      approvedBy = m.id
      method = 'pin'
    }
    const bad = checkQty(p, qty, user, 'free')
    if (bad) return setErr(bad)
    setBusy(true)
    freeTake({ productId: p.id, qty: Number(qty), takenBy, note, userId: user.id, approvedBy, approveMethod: method })
    toast(`🎁 נרשם: ${get('user', takenBy)?.name} לקח ${p.name} ×${qty}`)
    onClose()
  }
  return (
    <Modal title="🎁 לקיחה ללא תשלום (באישור מנהל)" onClose={onClose} small>
      <Field label="מוצר">
        <ProductSearch value={p} onPick={(x) => (setP(x), setErr(''))} />
      </Field>
      {p && (
        <>
          <Field label="כמות">
            <input type="number" inputMode="numeric" min="1" value={qty} onChange={(e) => setQty(e.target.value)} required />
          </Field>
          <Field label="מי לקח (חובה)">
            <select value={takenBy} onChange={(e) => setTakenBy(e.target.value)} required>
              <option value="">— בחר עובד —</option>
              {users.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.name}
                </option>
              ))}
            </select>
          </Field>
          <Field label="סיבה / הערה (חובה)">
            <input value={note} onChange={(e) => setNote(e.target.value)} required />
          </Field>
          {isMgr ? (
            <p className="muted small">✓ מאושר על ידך ({user.name}) כמנהל</p>
          ) : (
            <div className="card">
              <b>🔐 אישור מנהל</b>
              <Field label="מנהל">
                <select value={mgrId} onChange={(e) => setMgrId(e.target.value)} required>
                  <option value="">— בחר מנהל —</option>
                  {managers.map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.name}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="קוד מנהל">
                <input type="password" inputMode="numeric" autoComplete="off" value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, '').slice(0, 8))} required dir="ltr" />
              </Field>
            </div>
          )}
        </>
      )}
      {err && <div className="err">{err}</div>}
      <button className="btn primary big" style={{ width: '100%' }} disabled={busy || !p} onClick={ok}>
        ✓ אישור — הוצא מהמלאי
      </button>
    </Modal>
  )
}

// ---------- דוח פחת ולקיחות (בתוך דוחות) ----------
export function WasteReport({ sIso, eIso, users, user, fileTag }) {
  const v = useVersion()
  const [open, setOpen] = useState(false)
  const [edit, setEdit] = useState(false)
  const r = useMemo(() => {
    const moves = list('stock').filter((m) => (m.reason === 'waste' || m.reason === 'free') && m.createdAt >= sIso && m.createdAt < eIso)
    moves.sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))
    const waste = moves.filter((m) => m.reason === 'waste')
    const free = moves.filter((m) => m.reason === 'free')
    const name = (m) => m.productName || get('product', m.productId)?.name || '—'
    const group = (arr, key) => {
      const g = new Map()
      for (const m of arr) {
        const k = key(m)
        const x = g.get(k) || { k, qty: 0, cost: 0, n: 0 }
        x.qty += -m.qty
        x.cost = round2(x.cost + (m.totalCost || 0))
        x.n++
        g.set(k, x)
      }
      return [...g.values()].sort((a, b) => b.cost - a.cost || b.qty - a.qty)
    }
    const blocked = list('audit').filter((a) => a.action === 'stockout_blocked' && a.createdAt >= sIso && a.createdAt < eIso).length
    return {
      waste,
      free,
      name,
      wasteTotal: round2(waste.reduce((a, m) => a + (m.totalCost || 0), 0)),
      freeTotal: round2(free.reduce((a, m) => a + (m.totalCost || 0), 0)),
      byReason: group(waste, (m) => m.wasteReason || 'אחר'),
      byProduct: group(waste, name),
      byWorker: group(free, (m) => users.get(m.takenBy) || '—'),
      freeByProduct: group(free, name),
      blocked,
    }
  }, [v, sIso, eIso])

  function exportCsv(which) {
    const arr = which === 'waste' ? r.waste : r.free
    const head =
      which === 'waste'
        ? ['תאריך', 'שעה', 'מוצר', 'ברקוד', 'כמות', 'סיבה', 'הערה', 'עלות ליחידה', 'עלות כוללת', 'דיווח', 'מכשיר']
        : ['תאריך', 'שעה', 'מוצר', 'ברקוד', 'כמות', 'מי לקח', 'סיבה', 'עלות ליחידה', 'עלות כוללת', 'אישר', 'רשם', 'מכשיר']
    const rows = [head]
    for (const m of arr) {
      const d = new Date(m.createdAt)
      const base = [d.toLocaleDateString('he-IL'), d.toLocaleTimeString('he-IL', { hour: '2-digit', minute: '2-digit' }), r.name(m), m.barcode || '', -m.qty]
      if (which === 'waste') rows.push([...base, m.wasteReason || '', m.note || '', m.unitCost || 0, m.totalCost || 0, users.get(m.userId) || '', m.deviceName || ''])
      else rows.push([...base, users.get(m.takenBy) || '', m.note || '', m.unitCost || 0, m.totalCost || 0, users.get(m.approvedBy) || '', users.get(m.userId) || '', m.deviceName || ''])
    }
    downloadFile(`${which === 'waste' ? 'pchat' : 'lekicha'}-${fileTag}.csv`, toCsv(rows))
  }

  if (!r.waste.length && !r.free.length && !r.blocked)
    return (
      <div className="card">
        <h3>🗑 פחת ולקיחות ללא תשלום</h3>
        <Empty>אין בתקופה</Empty>
        {user.role === 'manager' && (
          <button className="btn small" onClick={() => setEdit(true)}>
            ⚙ סיבות פחת
          </button>
        )}
        {edit && <ReasonsEditor onClose={() => setEdit(false)} />}
      </div>
    )

  return (
    <div className="card">
      <div className="row gap-s wrap" style={{ alignItems: 'center' }}>
        <h3 className="grow">🗑 פחת ולקיחות ללא תשלום</h3>
        {user.role === 'manager' && (
          <button className="btn small" onClick={() => setEdit(true)}>
            ⚙ סיבות פחת
          </button>
        )}
        <button className="btn small" onClick={() => setOpen(!open)}>
          {open ? 'הסתר פירוט' : 'הצג פירוט'}
        </button>
      </div>
      <div className="kpis">
        <div className="kpi">
          <span>הפסד מפחת</span>
          <b>{money(r.wasteTotal)}</b>
          <small>{r.waste.reduce((a, m) => a - m.qty, 0)} יח׳ · {r.waste.length} דיווחים</small>
        </div>
        <div className="kpi">
          <span>לקיחות ללא תשלום</span>
          <b>{money(r.freeTotal)}</b>
          <small>{r.free.reduce((a, m) => a - m.qty, 0)} יח׳ · {r.free.length} פעמים</small>
        </div>
        {r.blocked > 0 && (
          <div className="kpi warn">
            <span>ניסיונות שנחסמו</span>
            <b>{r.blocked}</b>
            <small>כמות גדולה מהמלאי</small>
          </div>
        )}
      </div>

      <div className="two-col">
        <div>
          <h4>פחת לפי סיבה</h4>
          <MiniTable rows={r.byReason} />
          <h4>פחת לפי מוצר</h4>
          <MiniTable rows={r.byProduct} />
        </div>
        <div>
          <h4>לקיחות לפי עובד</h4>
          <MiniTable rows={r.byWorker} />
          <h4>לקיחות לפי מוצר</h4>
          <MiniTable rows={r.freeByProduct} />
        </div>
      </div>

      {open && (
        <>
          <div className="row gap-s" style={{ alignItems: 'center', marginTop: 12 }}>
            <h4 className="grow">יומן פחת</h4>
            <button className="btn small" onClick={() => exportCsv('waste')}>
              ⬇ אקסל
            </button>
          </div>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>מתי</th>
                  <th>מוצר</th>
                  <th>ברקוד</th>
                  <th>כמות</th>
                  <th>סיבה</th>
                  <th>הערה</th>
                  <th>עלות ליח׳</th>
                  <th>עלות כוללת</th>
                  <th>דיווח</th>
                </tr>
              </thead>
              <tbody>
                {r.waste.map((m) => (
                  <tr key={m.id}>
                    <td className="small">{fmtDT(m.createdAt)}</td>
                    <td>{r.name(m)}</td>
                    <td className="small">{m.barcode}</td>
                    <td>{-m.qty}</td>
                    <td>{m.wasteReason}</td>
                    <td className="small">{m.note}</td>
                    <td>{money(m.unitCost || 0)}</td>
                    <td>
                      <b>{money(m.totalCost || 0)}</b>
                    </td>
                    <td className="small">
                      {users.get(m.userId) || '—'} · {m.deviceName || ''}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {!r.waste.length && <Empty>אין פחת בתקופה</Empty>}
          </div>

          <div className="row gap-s" style={{ alignItems: 'center', marginTop: 12 }}>
            <h4 className="grow">יומן לקיחות ללא תשלום</h4>
            <button className="btn small" onClick={() => exportCsv('free')}>
              ⬇ אקסל
            </button>
          </div>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>מתי</th>
                  <th>מוצר</th>
                  <th>כמות</th>
                  <th>מי לקח</th>
                  <th>סיבה</th>
                  <th>עלות</th>
                  <th>אישר</th>
                  <th>רשם</th>
                </tr>
              </thead>
              <tbody>
                {r.free.map((m) => (
                  <tr key={m.id}>
                    <td className="small">{fmtDT(m.createdAt)}</td>
                    <td>{r.name(m)}</td>
                    <td>{-m.qty}</td>
                    <td>{users.get(m.takenBy) || '—'}</td>
                    <td className="small">{m.note}</td>
                    <td>{money(m.totalCost || 0)}</td>
                    <td>{users.get(m.approvedBy) || '—'}</td>
                    <td className="small">{users.get(m.userId) || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {!r.free.length && <Empty>אין לקיחות בתקופה</Empty>}
          </div>
        </>
      )}
      {edit && <ReasonsEditor onClose={() => setEdit(false)} />}
    </div>
  )
}

function MiniTable({ rows }) {
  if (!rows.length) return <p className="muted small">—</p>
  return (
    <table>
      <tbody>
        {rows.map((x) => (
          <tr key={x.k}>
            <td>{x.k}</td>
            <td>{x.qty} יח׳</td>
            <td>
              <b>{money(x.cost)}</b>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}

function ReasonsEditor({ onClose }) {
  const [txt, setTxt] = useState(() => wasteReasons().join('\n'))
  function ok() {
    const arr = [...new Set(txt.split('\n').map((x) => x.trim()).filter(Boolean))]
    setSetting('waste', { reasons: arr.length ? arr : WASTE_REASONS })
    toast('נשמר')
    onClose()
  }
  return (
    <Modal title="סיבות פחת" onClose={onClose} small>
      <p className="muted small">שורה לכל סיבה. בכל סיבה ההערה תמיד חובה.</p>
      <textarea rows={7} value={txt} onChange={(e) => setTxt(e.target.value)} style={{ width: '100%' }} />
      <button className="btn primary big" style={{ width: '100%' }} onClick={ok}>
        שמור
      </button>
    </Modal>
  )
}
