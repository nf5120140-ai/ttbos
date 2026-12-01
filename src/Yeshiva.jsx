// ============================================================
// תתבוס — התחשבנות מול הישיבה
// הישיבה משלמת לספקים עבור החנות → החנות חייבת לישיבה.
// קניות "על חשבון הישיבה" (סיום, שבת, צוות משרד…) → הישיבה חייבת לחנות.
// כל תנועה נשמרת ביומן ולא נמחקת. תיקון = ביטול התנועה (נרשם מי ומתי) ורישום חדש.
// ============================================================
import { useMemo, useState } from 'react'
import { list, get, getAny, round2, addYledger, voidYledger, yeshivaCats, setSetting, YESHIVA_CATS } from './db.js'
import { useVersion, money, fmtDT, toast, confirmDlg, Modal, Field, Empty, downloadFile, toCsv } from './ui.jsx'

const TYPES = {
  supplier_paid: { label: 'הישיבה שילמה לספק עבור החנות', sign: 'shop', icon: '🚚' },
  shop_paid: { label: 'החנות העבירה תשלום לישיבה', sign: 'shopPay', icon: '💸' },
  yeshiva_paid: { label: 'הישיבה שילמה לחנות על החיובים', sign: 'yPay', icon: '🏦' },
}

const isoDay = (d) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10)
const monthStart = (d) => new Date(d.getFullYear(), d.getMonth(), 1)

/** מאזן כולל (מאז ומעולם) */
export function yeshivaBalance(until = null) {
  let charges = 0, // הישיבה חייבת לחנות
    yPaid = 0,
    supplier = 0, // החנות חייבת לישיבה
    shopPaid = 0
  for (const s of list('sale')) {
    if (s.payment !== 'yeshiva' || s.voided) continue
    if (until && s.createdAt >= until) continue
    charges += s.total
  }
  for (const e of list('yledger')) {
    if (e.voided) continue
    const at = e.date ? e.date + 'T12:00:00' : e.createdAt
    if (until && at >= until) continue
    if (e.type === 'supplier_paid') supplier += e.amount
    else if (e.type === 'shop_paid') shopPaid += e.amount
    else if (e.type === 'yeshiva_paid') yPaid += e.amount
  }
  const yOwes = round2(charges - yPaid)
  const shopOwes = round2(supplier - shopPaid)
  return { charges: round2(charges), yPaid: round2(yPaid), supplier: round2(supplier), shopPaid: round2(shopPaid), yOwes, shopOwes, net: round2(shopOwes - yOwes) }
}

export function Yeshiva({ user }) {
  const v = useVersion()
  const [from, setFrom] = useState(() => isoDay(monthStart(new Date())))
  const [to, setTo] = useState(() => isoDay(new Date()))
  const [add, setAdd] = useState(null) // type
  const [cats, setCats] = useState(false)
  const [who, setWho] = useState('all')
  const [cat, setCat] = useState('all')
  const sIso = new Date(from + 'T00:00:00').toISOString()
  const eIso = new Date(new Date(to + 'T00:00:00').getTime() + 864e5).toISOString()

  const bal = useMemo(() => yeshivaBalance(), [v])
  const r = useMemo(() => {
    const users = new Map(list('user', true).map((u) => [u.id, u.name]))
    users.set('self', '🙋 קנייה עצמית')
    const all = list('sale')
      .filter((s) => s.payment === 'yeshiva' && s.createdAt >= sIso && s.createdAt < eIso)
      .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))
    const sales = all.filter((s) => (who === 'all' || s.yeshiva?.customerId === who) && (cat === 'all' || s.yeshiva?.category === cat))
    const ok = sales.filter((s) => !s.voided)
    const byCat = new Map()
    const byWho = new Map()
    for (const s of ok) {
      const c = s.yeshiva?.category || 'אחר'
      byCat.set(c, round2((byCat.get(c) || 0) + s.total))
      const w = s.yeshiva?.customerId || ''
      const x = byWho.get(w) || { name: s.yeshiva?.name || getAny('customer', w)?.name || '—', n: 0, total: 0 }
      x.n++
      x.total = round2(x.total + s.total)
      byWho.set(w, x)
    }
    const ledger = list('yledger')
      .filter((e) => {
        const at = e.date ? e.date + 'T12:00:00' : e.createdAt
        return at >= sIso && at < eIso
      })
      .sort((a, b) => ((a.date || a.createdAt) < (b.date || b.createdAt) ? 1 : -1))
    const sumL = (t) => round2(ledger.filter((e) => !e.voided && e.type === t).reduce((a, e) => a + e.amount, 0))
    const people = [...new Map(all.map((s) => [s.yeshiva?.customerId, s.yeshiva?.name || getAny('customer', s.yeshiva?.customerId)?.name])).entries()].filter((x) => x[0])
    return {
      users,
      sales,
      ok,
      total: round2(ok.reduce((a, s) => a + s.total, 0)),
      byCat: [...byCat.entries()].sort((a, b) => b[1] - a[1]),
      byWho: [...byWho.values()].sort((a, b) => b.total - a.total),
      ledger,
      supplier: sumL('supplier_paid'),
      shopPaid: sumL('shop_paid'),
      yPaid: sumL('yeshiva_paid'),
      people,
    }
  }, [v, sIso, eIso, who, cat])

  function quick(k) {
    const now = new Date()
    if (k === 'month') {
      setFrom(isoDay(monthStart(now)))
      setTo(isoDay(now))
    } else if (k === 'prev') {
      const a = new Date(now.getFullYear(), now.getMonth() - 1, 1)
      const b = new Date(now.getFullYear(), now.getMonth(), 0)
      setFrom(isoDay(a))
      setTo(isoDay(b))
    } else if (k === 'all') {
      const first = [...list('sale').filter((s) => s.payment === 'yeshiva').map((s) => s.createdAt), ...list('yledger').map((e) => e.date || e.createdAt)].sort()[0]
      setFrom(first ? first.slice(0, 10) : isoDay(now))
      setTo(isoDay(now))
    }
  }

  function exportCsv() {
    const rows = [['תאריך', 'שעה', 'סוג', 'מורשה / ספק', 'קטגוריה', 'הערה', 'פריטים', 'סכום', 'נרשם ע״י', 'בוטל']]
    for (const s of r.sales) {
      const d = new Date(s.createdAt)
      rows.push([
        d.toLocaleDateString('he-IL'),
        d.toLocaleTimeString('he-IL', { hour: '2-digit', minute: '2-digit' }),
        'חיוב על חשבון הישיבה',
        s.yeshiva?.name || '',
        s.yeshiva?.category || '',
        s.yeshiva?.note || '',
        s.items.map((i) => `${i.name} x${i.qty}`).join(' | '),
        s.total,
        r.users.get(s.sellerId) || '',
        s.voided ? 'כן' : '',
      ])
    }
    for (const e of r.ledger) {
      const d = new Date(e.date ? e.date + 'T12:00:00' : e.createdAt)
      rows.push([d.toLocaleDateString('he-IL'), '', TYPES[e.type]?.label || e.type, e.supplier || '', '', e.note || '', e.ref || '', e.amount, r.users.get(e.userId) || '', e.voided ? 'כן' : ''])
    }
    downloadFile(`yeshiva-${from}_${to}.csv`, toCsv(rows))
  }

  const [voiding, setVoiding] = useState(null)
  function doVoid(e) {
    setVoiding(e)
  }

  return (
    <div className="page">
      <div className="page-head">
        <h2>🏫 התחשבנות מול הישיבה</h2>
        <div className="row gap-s wrap">
          <button className="btn" onClick={() => setCats(true)}>
            ⚙ קטגוריות
          </button>
          <button className="btn" onClick={exportCsv}>
            ⬇ אקסל
          </button>
          <button className="btn" onClick={() => window.print()}>
            🖨 הדפסה / דוח לישיבה
          </button>
        </div>
      </div>

      <div className="card">
        <h3>מצב החשבון היום (מאז ומעולם)</h3>
        <div className="kpis">
          <Kpi label="הישיבה חייבת לחנות" value={money(bal.yOwes)} sub={`חיובים ${money(bal.charges)} · שולם ${money(bal.yPaid)}`} />
          <Kpi label="החנות חייבת לישיבה" value={money(bal.shopOwes)} sub={`ספקים ${money(bal.supplier)} · הועבר ${money(bal.shopPaid)}`} />
          <Kpi
            big
            label="סיכום"
            value={bal.net === 0 ? 'מאוזן' : money(Math.abs(bal.net))}
            sub={bal.net > 0 ? 'החנות חייבת לישיבה' : bal.net < 0 ? 'הישיבה חייבת לחנות' : 'אין חוב לאף צד'}
          />
        </div>
        <div className="row gap-s wrap" style={{ marginTop: 10 }}>
          {Object.entries(TYPES).map(([k, t]) => (
            <button key={k} className="btn" onClick={() => setAdd(k)}>
              + {t.icon} {t.label}
            </button>
          ))}
        </div>
      </div>

      <div className="period">
        <span>מ־</span>
        <input type="date" value={from} max={to} onChange={(e) => e.target.value && setFrom(e.target.value)} />
        <span>עד</span>
        <input type="date" value={to} min={from} onChange={(e) => e.target.value && setTo(e.target.value)} />
        <button className="btn small" onClick={() => quick('month')}>
          החודש
        </button>
        <button className="btn small" onClick={() => quick('prev')}>
          חודש קודם
        </button>
        <button className="btn small" onClick={() => quick('all')}>
          הכול
        </button>
      </div>
      <div className="toolbar">
        <select value={who} onChange={(e) => setWho(e.target.value)}>
          <option value="all">כל המורשים</option>
          {r.people.map(([id, n]) => (
            <option key={id} value={id}>
              {n}
            </option>
          ))}
        </select>
        <select value={cat} onChange={(e) => setCat(e.target.value)}>
          <option value="all">כל הקטגוריות</option>
          {[...new Set([...yeshivaCats(), ...r.byCat.map((x) => x[0])])].map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </select>
      </div>

      <div className="kpis">
        <Kpi label="חיובים על חשבון הישיבה בתקופה" value={money(r.total)} sub={`${r.ok.length} קניות`} />
        <Kpi label="הישיבה שילמה לספקים" value={money(r.supplier)} />
        <Kpi label="החנות העבירה לישיבה" value={money(r.shopPaid)} />
        <Kpi label="הישיבה שילמה לחנות" value={money(r.yPaid)} />
      </div>

      <div className="two-col">
        <div className="card">
          <h3>לפי קטגוריה</h3>
          {r.byCat.length ? (
            <table>
              <tbody>
                {r.byCat.map(([c, t]) => (
                  <tr key={c}>
                    <td>{c}</td>
                    <td>
                      <b>{money(t)}</b>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <Empty>אין חיובים</Empty>
          )}
        </div>
        <div className="card">
          <h3>לפי מורשה</h3>
          {r.byWho.length ? (
            <table>
              <tbody>
                {r.byWho.map((x) => (
                  <tr key={x.name}>
                    <td>{x.name}</td>
                    <td>{x.n} קניות</td>
                    <td>
                      <b>{money(x.total)}</b>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <Empty>אין חיובים</Empty>
          )}
        </div>
      </div>

      <div className="card">
        <h3>חיובים על חשבון הישיבה</h3>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>מתי</th>
                <th>מורשה</th>
                <th>קטגוריה</th>
                <th>הערה</th>
                <th>פריטים</th>
                <th>סכום</th>
                <th>נרשם ע״י</th>
              </tr>
            </thead>
            <tbody>
              {r.sales.map((s) => (
                <tr key={s.id} className={s.voided ? 'voided' : ''}>
                  <td className="small">{fmtDT(s.createdAt)}</td>
                  <td>{s.yeshiva?.name || '—'}</td>
                  <td>{s.yeshiva?.category}</td>
                  <td className="small">{s.yeshiva?.note}</td>
                  <td className="small">{s.items.map((i) => `${i.name}${i.qty > 1 ? ' ×' + i.qty : ''}`).join(', ')}</td>
                  <td>
                    <b>{money(s.total)}</b>
                    {s.voided && <small className="neg"> בוטל</small>}
                  </td>
                  <td className="small">
                    {r.users.get(s.sellerId) || '—'} · {s.deviceName || ''}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {!r.sales.length && <Empty>אין חיובים בתקופה</Empty>}
        </div>
      </div>

      <div className="card">
        <h3>יומן תנועות מול הישיבה</h3>
        <p className="muted small">תנועות לא נמחקות. טעות מתקנים בביטול התנועה (נרשם מי ביטל ולמה) ורישום מחדש.</p>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>תאריך</th>
                <th>סוג</th>
                <th>ספק / אסמכתא</th>
                <th>הערה</th>
                <th>סכום</th>
                <th>נרשם ע״י</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {r.ledger.map((e) => (
                <tr key={e.id} className={e.voided ? 'voided' : ''}>
                  <td className="small">
                    {e.date ? new Date(e.date + 'T12:00:00').toLocaleDateString('he-IL') : fmtDT(e.createdAt)}
                    <br />
                    <small className="muted">הוזן {fmtDT(e.createdAt)}</small>
                  </td>
                  <td>
                    {TYPES[e.type]?.icon} {TYPES[e.type]?.label || e.type}
                  </td>
                  <td className="small">
                    {e.supplier}
                    {e.ref ? ` · ${e.ref}` : ''}
                  </td>
                  <td className="small">{e.note}</td>
                  <td>
                    <b>{money(e.amount)}</b>
                  </td>
                  <td className="small">{r.users.get(e.userId) || '—'}</td>
                  <td>
                    {e.voided ? (
                      <small className="neg">
                        בוטל ע״י {r.users.get(e.voided.by) || ''} {e.voided.reason ? `(${e.voided.reason})` : ''}
                      </small>
                    ) : e.billPayId ? (
                      <small className="muted">מתשלום ספק — ביטול בעמוד הספקים</small>
                    ) : (
                      <button className="btn small danger" onClick={() => doVoid(e)}>
                        ביטול
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {!r.ledger.length && <Empty>אין תנועות בתקופה</Empty>}
        </div>
      </div>

      {add && <AddEntry type={add} user={user} onClose={() => setAdd(null)} />}
      {cats && <CatsEditor onClose={() => setCats(false)} />}
      {voiding && (
        <ReasonModal
          question={`לבטל את התנועה "${TYPES[voiding.type]?.label}" של ${money(voiding.amount)}?`}
          onDone={(reason) => {
            if (reason != null) {
              voidYledger(voiding, user.id, reason)
              toast('התנועה בוטלה (נשארת ביומן)')
            }
            setVoiding(null)
          }}
        />
      )}
    </div>
  )
}

function ReasonModal({ question, onDone }) {
  const [t, setT] = useState('')
  return (
    <Modal title="סיבה" onClose={() => onDone(null)} small>
      <p>{question}</p>
      <Field label="סיבה (חובה)">
        <input value={t} onChange={(e) => setT(e.target.value)} required autoFocus />
      </Field>
      <button className="btn danger big" style={{ width: '100%' }} disabled={!t.trim()} onClick={() => onDone(t.trim())}>
        בטל תנועה
      </button>
    </Modal>
  )
}

function AddEntry({ type, user, onClose }) {
  const [amount, setAmount] = useState('')
  const [date, setDate] = useState(() => isoDay(new Date()))
  const [supplier, setSupplier] = useState('')
  const [ref, setRef] = useState('')
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const t = TYPES[type]
  const suppliers = list('supplier').map((s) => s.name).filter(Boolean)
  const a = round2(Number(amount))
  const missing = !(a > 0) ? 'סכום' : type === 'supplier_paid' && !supplier.trim() ? 'ספק' : ''
  function ok() {
    if (busy) return
    if (missing) return toast('חסר: ' + missing, 'err')
    setBusy(true)
    addYledger({ type, amount: a, date, supplier: supplier.trim(), ref: ref.trim(), note: note.trim(), userId: user.id })
    toast('נרשם')
    onClose()
  }
  return (
    <Modal title={t.icon + ' ' + t.label} onClose={onClose} small>
      <Field label="סכום (₪)">
        <input type="number" inputMode="decimal" min="0" value={amount} onChange={(e) => setAmount(e.target.value)} required autoFocus />
      </Field>
      <Field label="תאריך">
        <input type="date" value={date} onChange={(e) => setDate(e.target.value)} required />
      </Field>
      {type === 'supplier_paid' && (
        <Field label="ספק (חובה)">
          <input value={supplier} onChange={(e) => setSupplier(e.target.value)} list="y-suppliers" required />
          <datalist id="y-suppliers">
            {suppliers.map((s) => (
              <option key={s} value={s} />
            ))}
          </datalist>
        </Field>
      )}
      <Field label="אסמכתא (מס׳ חשבונית / העברה)">
        <input value={ref} onChange={(e) => setRef(e.target.value)} />
      </Field>
      <Field label="הערה">
        <input value={note} onChange={(e) => setNote(e.target.value)} />
      </Field>
      <button className="btn primary big" style={{ width: '100%' }} disabled={busy} onClick={ok}>
        ✓ רשום
      </button>
    </Modal>
  )
}

function CatsEditor({ onClose }) {
  const [txt, setTxt] = useState(() => yeshivaCats().join('\n'))
  function ok() {
    const arr = [...new Set(txt.split('\n').map((x) => x.trim()).filter(Boolean))]
    setSetting('yeshiva', { categories: arr.length ? arr : YESHIVA_CATS })
    toast('נשמר')
    onClose()
  }
  return (
    <Modal title="קטגוריות לקנייה על חשבון הישיבה" onClose={onClose} small>
      <p className="muted small">שורה לכל קטגוריה</p>
      <textarea rows={7} value={txt} onChange={(e) => setTxt(e.target.value)} style={{ width: '100%' }} />
      <button className="btn primary big" style={{ width: '100%' }} onClick={ok}>
        שמור
      </button>
    </Modal>
  )
}

function Kpi({ label, value, sub, big }) {
  return (
    <div className={'kpi' + (big ? ' big' : '')}>
      <span>{label}</span>
      <b>{value}</b>
      {sub && <small>{sub}</small>}
    </div>
  )
}
