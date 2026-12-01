// ============================================================
// תתבוס — חשבונות ספקים (מנהל בלבד)
// כרטיס לכל ספק: חשבוניות לתשלום, תשלומים מלאים / חלקיים, חוב פתוח, התראה על איחור.
// חשבונית שנקלטה במלאי (סריקת חשבונית) נכנסת לכאן אוטומטית.
// תשלום שהישיבה שילמה לספק נרשם אוטומטית גם בהתחשבנות מול הישיבה.
// שום דבר לא נמחק: טעות מבטלים עם סיבה, והביטול נשאר ביומן.
// ============================================================
import { useMemo, useState } from 'react'
import { list, get, round2, addBill, billStatus, billPaid, payBill, voidBill, voidBillPay, addDays } from './db.js'
import { yeshivaBalance } from './Yeshiva.jsx'
import { useVersion, money, fmtDT, toast, Modal, Field, Empty, downloadFile, toCsv } from './ui.jsx'

const ST = { open: 'לא שולם', partial: 'שולם חלקית', paid: 'שולם', void: 'בוטל' }
const PAYER = { shop: 'החנות', yeshiva: 'הישיבה' }
const today = () => {
  const d = new Date()
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10)
}
const dmy = (iso) => (iso ? new Date(iso + 'T12:00:00').toLocaleDateString('he-IL') : '')

export function useOverdueCount() {
  const v = useVersion()
  return useMemo(() => list('bill').filter((b) => !b.voided && billStatus(b).overdue).length, [v])
}

export function Suppliers({ user, onOpenYeshiva }) {
  const v = useVersion()
  const [sel, setSel] = useState(null) // supplierId
  const [filter, setFilter] = useState('debt') // debt | all | overdue
  const [newSup, setNewSup] = useState(false)

  const data = useMemo(() => {
    const bills = list('bill').filter((b) => !b.voided)
    const by = new Map()
    for (const s of list('supplier')) by.set(s.id, { s, open: 0, overdue: 0, overdueSum: 0, bills: 0, nextDue: null })
    for (const b of bills) {
      const x = by.get(b.supplierId) || { s: { id: b.supplierId, name: b.supplierName || '(ספק שנמחק)' }, open: 0, overdue: 0, overdueSum: 0, bills: 0, nextDue: null }
      const st = billStatus(b)
      x.bills++
      x.open = round2(x.open + st.left)
      if (st.overdue) {
        x.overdue++
        x.overdueSum = round2(x.overdueSum + st.left)
      }
      if (st.left > 0 && (!x.nextDue || b.dueDate < x.nextDue)) x.nextDue = b.dueDate
      by.set(b.supplierId, x)
    }
    const rows = [...by.values()].sort((a, b) => b.overdueSum - a.overdueSum || b.open - a.open || a.s.name.localeCompare(b.s.name, 'he'))
    return {
      rows,
      total: round2(rows.reduce((a, x) => a + x.open, 0)),
      overdueSum: round2(rows.reduce((a, x) => a + x.overdueSum, 0)),
      overdueN: rows.reduce((a, x) => a + x.overdue, 0),
      unlinked: list('invoice').filter((i) => i.supplierId && !list('bill').some((b) => b.invoiceId === i.id)),
    }
  }, [v])
  const yb = useMemo(() => yeshivaBalance(), [v])
  const shown = data.rows.filter((x) => (filter === 'all' ? true : filter === 'overdue' ? x.overdue > 0 : x.open > 0))

  function exportCsv() {
    const rows = [['ספק', 'מס׳ חשבונית', 'תאריך', 'סכום', 'שולם', 'יתרה לתשלום', 'תאריך יעד', 'מצב', 'באיחור']]
    for (const b of list('bill').sort((a, b) => (a.date < b.date ? -1 : 1))) {
      const st = billStatus(b)
      rows.push([get('supplier', b.supplierId)?.name || b.supplierName, b.number, dmy(b.date), b.amount, st.paid, st.left, dmy(b.dueDate), ST[st.st], st.overdue ? 'כן' : ''])
    }
    downloadFile(`chovot-sapakim-${today()}.csv`, toCsv(rows))
  }
  function importOld() {
    let n = 0
    for (const i of data.unlinked) {
      addBill({ supplierId: i.supplierId, number: i.docNumber, date: i.docDate || i.createdAt.slice(0, 10), amount: i.docTotal ?? i.total, invoiceId: i.id, note: 'נוסף מחשבונית שנקלטה במלאי', userId: user.id })
      n++
    }
    toast(`נוספו ${n} חשבוניות לחובות`)
  }

  if (sel) return <SupplierCard id={sel} user={user} onBack={() => setSel(null)} />

  return (
    <div className="page">
      <div className="page-head">
        <h2>💼 חשבונות ספקים</h2>
        <div className="row gap-s wrap">
          <button className="btn" onClick={exportCsv}>
            ⬇ דוח חובות לאקסל
          </button>
          <button className="btn" onClick={() => window.print()}>
            🖨 הדפסה
          </button>
          <button className="btn primary" onClick={() => setNewSup(true)}>
            + חשבונית לתשלום
          </button>
        </div>
      </div>

      <div className="kpis">
        <Kpi big label="סה״כ חוב פתוח לספקים" value={money(data.total)} />
        <Kpi label="⚠ באיחור" value={money(data.overdueSum)} sub={`${data.overdueN} חשבוניות`} warn={data.overdueN > 0} />
        <button className="kpi" style={{ textAlign: 'inherit', cursor: 'pointer' }} onClick={onOpenYeshiva}>
          <span>🏫 מול הישיבה</span>
          <b>{yb.net === 0 ? 'מאוזן' : money(Math.abs(yb.net))}</b>
          <small>{yb.net > 0 ? 'החנות חייבת לישיבה' : yb.net < 0 ? 'הישיבה חייבת לחנות' : 'אין חוב'} · לפירוט ›</small>
        </button>
      </div>

      {data.unlinked.length > 0 && (
        <div className="info" style={{ margin: '8px 0' }}>
          יש {data.unlinked.length} חשבוניות שנקלטו במלאי לפני שהיה מעקב תשלומים.{' '}
          <button className="btn small" onClick={importOld}>
            הוסף אותן לחובות
          </button>
        </div>
      )}

      <div className="toolbar">
        <select value={filter} onChange={(e) => setFilter(e.target.value)}>
          <option value="debt">ספקים עם חוב פתוח</option>
          <option value="overdue">רק באיחור</option>
          <option value="all">כל הספקים</option>
        </select>
      </div>

      <div className="cards">
        {shown.map((x) => (
          <div className="card cust" key={x.s.id} onClick={() => setSel(x.s.id)} style={{ cursor: 'pointer' }}>
            <div className="cust-top">
              <div>
                <b>{x.s.name}</b>
                {x.overdue > 0 && <span className="tag st-overdue"> ⚠ {x.overdue} באיחור</span>}
                <div className="muted small">
                  {x.s.phone || ''} {x.bills ? `· ${x.bills} חשבוניות` : ''}
                  {x.nextDue ? ` · יעד קרוב: ${dmy(x.nextDue)}` : ''}
                </div>
              </div>
              <div className={'bal ' + (x.overdue ? 'neg' : x.open > 0 ? 'warn' : 'pos-bal')}>{money(x.open)}</div>
            </div>
          </div>
        ))}
      </div>
      {!shown.length && <Empty>{filter === 'all' ? 'אין ספקים. מוסיפים ספקים במסך "הזמנות".' : 'אין חובות פתוחים 🎉'}</Empty>}
      {newSup && <BillModal user={user} onClose={() => setNewSup(false)} />}
    </div>
  )
}

function SupplierCard({ id, user, onBack }) {
  const v = useVersion()
  const s = get('supplier', id) || { id, name: list('bill').find((b) => b.supplierId === id)?.supplierName || 'ספק' }
  const [add, setAdd] = useState(false)
  const [pay, setPay] = useState(null)
  const [voiding, setVoiding] = useState(null) // {kind, rec}
  const [showVoid, setShowVoid] = useState(false)
  const users = new Map(list('user', true).map((u) => [u.id, u.name]))
  const bills = useMemo(
    () =>
      list('bill')
        .filter((b) => b.supplierId === id && (showVoid || !b.voided))
        .sort((a, b) => (a.date < b.date ? 1 : -1)),
    [v, id, showVoid]
  )
  const pays = useMemo(
    () =>
      list('billpay')
        .filter((p) => p.supplierId === id)
        .sort((a, b) => ((a.date || a.createdAt) < (b.date || b.createdAt) ? 1 : -1)),
    [v, id]
  )
  const open = round2(bills.filter((b) => !b.voided).reduce((a, b) => a + billStatus(b).left, 0))
  const billNo = (bid) => get('bill', bid)?.number || ''

  return (
    <div className="page">
      <div className="page-head">
        <h2>
          <button className="btn small" onClick={onBack}>
            → חזרה
          </button>{' '}
          {s.name}
        </h2>
        <div className="row gap-s wrap">
          <span className="pill">חוב פתוח: {money(open)}</span>
          <button className="btn primary" onClick={() => setAdd(true)}>
            + חשבונית לתשלום
          </button>
        </div>
      </div>
      <div className="muted small" style={{ marginBottom: 8 }}>
        {[s.phone && '📞 ' + s.phone, s.email && '✉ ' + s.email, `ימי אשראי: ${s.payDays ?? 30}`, s.notes].filter(Boolean).join(' · ')}
      </div>

      <div className="card">
        <div className="row gap-s" style={{ alignItems: 'center' }}>
          <h3 className="grow">חשבוניות</h3>
          <label className="chk">
            <input type="checkbox" checked={showVoid} onChange={(e) => setShowVoid(e.target.checked)} /> הצג גם מבוטלות
          </label>
        </div>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>מס׳</th>
                <th>תאריך</th>
                <th>סכום</th>
                <th>שולם</th>
                <th>יתרה</th>
                <th>יעד לתשלום</th>
                <th>מצב</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {bills.map((b) => {
                const st = billStatus(b)
                return (
                  <tr key={b.id} className={b.voided ? 'voided' : st.overdue ? 'overdue-row' : ''}>
                    <td>
                      {b.number || '—'}
                      {b.invoiceId && <small className="muted"> 📄 מקליטה</small>}
                      {b.note && !b.invoiceId && <div className="muted small">{b.note}</div>}
                    </td>
                    <td>{dmy(b.date)}</td>
                    <td>{money(b.amount)}</td>
                    <td>{money(st.paid)}</td>
                    <td>
                      <b>{money(st.left)}</b>
                    </td>
                    <td className={st.overdue ? 'neg' : ''}>
                      {dmy(b.dueDate)}
                      {st.overdue && ' ⚠'}
                    </td>
                    <td>
                      <span className={'tag st-' + st.st}>{ST[st.st]}</span>
                      {b.voided && <div className="muted small">{users.get(b.voided.by)}: {b.voided.reason}</div>}
                    </td>
                    <td className="row gap-s">
                      {!b.voided && st.left > 0 && (
                        <button className="btn small green" onClick={() => setPay(b)}>
                          תשלום
                        </button>
                      )}
                      {!b.voided && st.paid === 0 && (
                        <button className="btn small danger" onClick={() => setVoiding({ kind: 'bill', rec: b })}>
                          ביטול
                        </button>
                      )}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
          {!bills.length && <Empty>אין חשבוניות</Empty>}
        </div>
      </div>

      <div className="card">
        <h3>תשלומים</h3>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>תאריך</th>
                <th>חשבונית</th>
                <th>סכום</th>
                <th>שילם</th>
                <th>אמצעי / אסמכתא</th>
                <th>נרשם ע״י</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {pays.map((p) => (
                <tr key={p.id} className={p.voided ? 'voided' : ''}>
                  <td>{dmy(p.date)}</td>
                  <td>{billNo(p.billId) || '—'}</td>
                  <td>
                    <b>{money(p.amount)}</b>
                  </td>
                  <td>{p.payer === 'yeshiva' ? '🏫 הישיבה' : 'החנות'}</td>
                  <td className="small">{[p.method, p.ref, p.note].filter(Boolean).join(' · ')}</td>
                  <td className="small">
                    {users.get(p.userId) || '—'} · {fmtDT(p.createdAt)}
                  </td>
                  <td>
                    {p.voided ? (
                      <small className="neg">
                        בוטל ע״י {users.get(p.voided.by)} ({p.voided.reason})
                      </small>
                    ) : (
                      <button className="btn small danger" onClick={() => setVoiding({ kind: 'pay', rec: p })}>
                        ביטול
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {!pays.length && <Empty>אין תשלומים</Empty>}
        </div>
      </div>

      {add && <BillModal user={user} supplierId={id} onClose={() => setAdd(false)} />}
      {pay && <PayModal bill={pay} user={user} onClose={() => setPay(null)} />}
      {voiding && (
        <ReasonModal
          question={voiding.kind === 'bill' ? `לבטל את חשבונית ${voiding.rec.number || ''} על ${money(voiding.rec.amount)}?` : `לבטל תשלום של ${money(voiding.rec.amount)}?${voiding.rec.payer === 'yeshiva' ? ' (יבוטל גם הרישום מול הישיבה)' : ''}`}
          onDone={(reason) => {
            if (reason != null) {
              if (voiding.kind === 'bill') voidBill(voiding.rec, user.id, reason)
              else voidBillPay(voiding.rec, user.id, reason)
              toast('בוטל (נשאר ביומן)')
            }
            setVoiding(null)
          }}
        />
      )}
    </div>
  )
}

function BillModal({ user, supplierId, onClose }) {
  const sups = list('supplier').sort((a, b) => a.name.localeCompare(b.name, 'he'))
  const [sid, setSid] = useState(supplierId || '')
  const [number, setNumber] = useState('')
  const [date, setDate] = useState(today())
  const [amount, setAmount] = useState('')
  const [due, setDue] = useState('')
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const sup = sid ? get('supplier', sid) : null
  const autoDue = addDays(date, sup?.payDays ?? 30)
  const a = round2(Number(amount))
  const missing = !sid ? 'ספק' : !(a > 0) ? 'סכום' : !date ? 'תאריך' : ''
  function ok() {
    if (busy) return
    if (missing) return toast('חסר: ' + missing, 'err')
    if (number.trim() && list('bill').some((b) => !b.voided && b.supplierId === sid && b.number === number.trim())) return toast('חשבונית עם המספר הזה כבר רשומה לספק', 'err')
    setBusy(true)
    addBill({ supplierId: sid, number, date, amount: a, dueDate: due || autoDue, note: note.trim(), userId: user.id })
    toast('נרשם')
    onClose()
  }
  return (
    <Modal title="חשבונית / תעודה לתשלום" onClose={onClose} small>
      <Field label="ספק">
        <select value={sid} onChange={(e) => setSid(e.target.value)} required autoFocus={!supplierId} disabled={!!supplierId}>
          <option value="">— בחר ספק —</option>
          {sups.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </select>
      </Field>
      <Field label="מס׳ חשבונית">
        <input value={number} onChange={(e) => setNumber(e.target.value)} autoFocus={!!supplierId} />
      </Field>
      <Field label="תאריך חשבונית">
        <input type="date" value={date} onChange={(e) => setDate(e.target.value)} required />
      </Field>
      <Field label="סכום (₪)">
        <input type="number" inputMode="decimal" min="0" value={amount} onChange={(e) => setAmount(e.target.value)} required />
      </Field>
      <Field label="תאריך יעד לתשלום" hint={`ריק = ${dmy(autoDue)} (${sup?.payDays ?? 30} ימי אשראי)`}>
        <input type="date" value={due} onChange={(e) => setDue(e.target.value)} />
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

function PayModal({ bill, user, onClose }) {
  const st = billStatus(bill)
  const [amount, setAmount] = useState(String(st.left))
  const [date, setDate] = useState(today())
  const [payer, setPayer] = useState('shop')
  const [method, setMethod] = useState('')
  const [ref, setRef] = useState('')
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const a = round2(Number(amount))
  function ok() {
    if (busy) return
    if (!(a > 0)) return toast('חסר: סכום', 'err')
    if (a > st.left + 0.001) return toast(`הסכום גדול מהיתרה לתשלום (${money(st.left)})`, 'err')
    if (!method) return toast('חסר: אמצעי תשלום', 'err')
    setBusy(true)
    payBill({ bill, amount: a, date, method, ref: ref.trim(), note: note.trim(), payer, userId: user.id })
    toast(a < st.left ? `נרשם תשלום חלקי — נשאר ${money(round2(st.left - a))}` : '✓ החשבונית שולמה')
    onClose()
  }
  return (
    <Modal title={`תשלום — חשבונית ${bill.number || ''} (${money(st.left)} לתשלום)`} onClose={onClose} small>
      <Field label="מי שילם">
        <div className="seg">
          {Object.entries(PAYER).map(([k, l]) => (
            <button key={k} type="button" className={payer === k ? 'on' : ''} onClick={() => setPayer(k)}>
              {k === 'yeshiva' ? '🏫 ' : ''}
              {l}
            </button>
          ))}
        </div>
      </Field>
      {payer === 'yeshiva' && <p className="muted small">יירשם אוטומטית גם בהתחשבנות: החנות חייבת את הסכום לישיבה.</p>}
      <Field label="סכום (₪) — אפשר תשלום חלקי">
        <input type="number" inputMode="decimal" min="0" value={amount} onChange={(e) => setAmount(e.target.value)} required autoFocus />
      </Field>
      <Field label="תאריך תשלום">
        <input type="date" value={date} onChange={(e) => setDate(e.target.value)} required />
      </Field>
      <Field label="אמצעי תשלום">
        <select value={method} onChange={(e) => setMethod(e.target.value)} required>
          <option value="">— בחר —</option>
          {['העברה בנקאית', "צ'ק", 'מזומן', 'אשראי', 'קיזוז', 'אחר'].map((m) => (
            <option key={m}>{m}</option>
          ))}
        </select>
      </Field>
      <Field label="אסמכתא (מס׳ צ׳ק / העברה)">
        <input value={ref} onChange={(e) => setRef(e.target.value)} />
      </Field>
      <Field label="הערה">
        <input value={note} onChange={(e) => setNote(e.target.value)} />
      </Field>
      <button className="btn green big" style={{ width: '100%' }} disabled={busy} onClick={ok}>
        ✓ רשום תשלום
      </button>
    </Modal>
  )
}

function ReasonModal({ question, onDone }) {
  const [t, setT] = useState('')
  return (
    <Modal title="ביטול" onClose={() => onDone(null)} small>
      <p>{question}</p>
      <Field label="סיבה (חובה)">
        <input value={t} onChange={(e) => setT(e.target.value)} required autoFocus />
      </Field>
      <button className="btn danger big" style={{ width: '100%' }} disabled={!t.trim()} onClick={() => onDone(t.trim())}>
        בטל
      </button>
    </Modal>
  )
}

function Kpi({ label, value, sub, big, warn }) {
  return (
    <div className={'kpi' + (big ? ' big' : '') + (warn ? ' warn' : '')}>
      <span>{label}</span>
      <b>{value}</b>
      {sub && <small>{sub}</small>}
    </div>
  )
}
