// ============================================================
// תתבוס — מרכז החזרות, החלפות וביטולים
// חלונית אחת: בוחרים סוג פעולה → עסקה מקורית (או בלי) → מה חוזר / מה נלקח →
// ההפרש מחושב אוטומטית → אמצעי החזר/תשלום → סיבה → מסך סיכום → אישור.
// אשראי: ביטול או החזר לכרטיס כבויים כרגע. בעסקת אשראי אפשר רק החלפה או זיכוי לארנק.
// ============================================================
import { useMemo, useState } from 'react'
import { list, get, getAny, round2, hashPin, stockOf, productHasCode, productCodes, returnedQty, doReturn, cancelSale, saleNo, walletCanPay, balanceOf } from './db.js'
import { useScanTarget } from './scan.js'
import { paymentLabel } from './Credit.jsx'
import { openDrawer } from './drawer.js'
import { money, fmtDT, toast, can, Modal, Field, Empty } from './ui.jsx'

export const RET_TYPES = {
  return: { icon: '↩', label: 'החזרת מוצר', perm: 'returns', desc: 'המוצר חוזר למלאי, והלקוח מקבל את הכסף בחזרה (מזומן או זיכוי לארנק).' },
  exchange: { icon: '🔄', label: 'החלפת מוצר', perm: 'exchange', desc: 'מוצר אחד או יותר חוזר, ומוצר אחר נלקח במקומו. ההפרש מחושב אוטומטית.' },
  partial: { icon: '✂', label: 'ביטול חלק מקנייה', perm: 'partial', desc: 'מורידים פריט אחד או יותר מעסקה קיימת, בלי לבטל את כל העסקה.' },
  full: { icon: '✖', label: 'ביטול עסקה מלאה', perm: 'void', desc: 'כל העסקה מתבטלת: כל המוצרים חוזרים למלאי והכסף חוזר.' },
}
const isCard = (s) => s && (s.payment === 'credit' || s.payment === 'terminal')
const paidUnit = (s, i) => round2(i.price * (1 - (Number(s.discountPct) || 0) / 100))
const custName = (id) => (id ? getAny('customer', id)?.name || '' : '')

export function ReturnsCenter({ user, onClose }) {
  const [type, setType] = useState(null)
  const [sale, setSale] = useState(null)
  const [noSale, setNoSale] = useState(false)
  const [back, setBack] = useState([]) // {key, productId, name, qty, max, price, cost, general, damaged}
  const [out, setOut] = useState([])
  const [pay, setPay] = useState('')
  const [custId, setCustId] = useState('')
  const [term, setTerm] = useState({ confirmation: '', phone: '' })
  const [reason, setReason] = useState('')
  const [step, setStep] = useState('edit') // edit | summary
  const [mgr, setMgr] = useState({ id: '', pin: '' })
  const [busy, setBusy] = useState(false)

  const t = type ? RET_TYPES[type] : null
  const allowed = t ? can(user, t.perm) : true
  const card = isCard(sale)
  const backTotal = round2(back.reduce((a, l) => a + l.qty * l.price, 0))
  const outTotal = round2(out.reduce((a, l) => a + l.qty * l.price, 0))
  const diff = round2(outTotal - backTotal) // > 0 הלקוח משלם · < 0 מחזירים ללקוח
  const fullTotal = sale ? sale.total : 0
  const customer = custId ? get('customer', custId) : null

  // ---- אפשרויות התחשבנות לפי ההפרש ולפי איך שולמה העסקה המקורית ----
  const options = useMemo(() => {
    if (type === 'full') return []
    if (diff === 0) return [['even', 'אין הפרש', true]]
    if (diff > 0)
      return [
        ['cash', '💵 הלקוח משלם במזומן', true],
        ['wallet', '👛 מהארנק של הלקוח', true],
        ['terminal', '📟 הלקוח משלם באשראי במסופון', can(user, 'terminal')],
      ]
    const orig = sale?.payment
    return [
      ['wallet', '👛 זיכוי לארנק של הלקוח', true],
      ['cash', '💵 החזר במזומן', !sale || orig === 'cash', orig && orig !== 'cash' ? 'רק בעסקה ששולמה במזומן' : ''],
      ...(orig === 'yeshiva' ? [['yeshiva', '🏫 זיכוי לחשבון הישיבה', true]] : []),
      ['card', '💳 החזר לכרטיס אשראי', false, 'כבוי כרגע'],
    ]
  }, [type, diff, sale?.id])

  function pickType(k) {
    setType(k)
    setSale(null)
    setNoSale(false)
    setBack([])
    setOut([])
    setPay('')
    setStep('edit')
  }
  function pickSale(s) {
    setSale(s)
    setCustId(s.customerId || '')
    const done = returnedQty(s.id)
    const lines = s.items
      .filter((i) => i.qty > 0)
      .map((i, idx) => {
        const max = i.qty - (done.get(i.productId) || 0)
        return { key: 's' + idx, productId: i.productId, name: i.name, qty: type === 'full' || type === 'partial' ? 0 : 0, max, price: paidUnit(s, i), regularPrice: i.regularPrice ?? i.price, cost: i.cost || 0, category: i.category || '', barcode: i.barcode || '', general: !!i.general, damaged: false }
      })
      .filter((l) => l.max > 0)
    if (type === 'full') lines.forEach((l) => (l.qty = l.max))
    setBack(lines)
    setPay('')
  }

  // ---- סריקה: בהחלפה — מוצר חדש נכנס ל"נלקח"; אחרת — מוצר שחוזר ----
  function addOut(p) {
    setOut((o) => {
      const ex = o.find((x) => x.productId === p.id)
      if (ex) return o.map((x) => (x === ex ? { ...x, qty: x.qty + 1 } : x))
      return [...o, { key: 'o' + p.id, productId: p.id, name: p.name, qty: 1, price: Number(p.price) || 0, regularPrice: Number(p.price) || 0, cost: Number(p.cost) || 0, category: p.category || '', barcode: p.barcode || '' }]
    })
  }
  function addBackFree(p) {
    setBack((b) => {
      const ex = b.find((x) => x.productId === p.id)
      if (ex) return b.map((x) => (x === ex ? { ...x, qty: x.qty + 1 } : x))
      return [...b, { key: 'b' + p.id, productId: p.id, name: p.name, qty: 1, max: 999, price: Number(p.price) || 0, regularPrice: Number(p.price) || 0, cost: Number(p.cost) || 0, category: p.category || '', barcode: p.barcode || '', damaged: false }]
    })
  }
  function onScan(code) {
    const p = list('product').find((x) => x.active !== false && productHasCode(x, code))
    if (!p) return toast('לא נמצא ברקוד ' + code, 'err')
    if (step !== 'edit' || !type || type === 'full') return
    if (sale) {
      // קודם — אם המוצר בעסקה ועוד לא הוחזר כולו, מסמנים אותו כחוזר
      const l = back.find((x) => x.productId === p.id && x.qty < x.max)
      if (l && (type !== 'exchange' || !out.length || l.qty === 0)) {
        setBack((b) => b.map((x) => (x === l ? { ...x, qty: x.qty + 1 } : x)))
        return toast('↩ ' + p.name)
      }
      if (type === 'exchange') {
        addOut(p)
        return toast('➕ נלקח: ' + p.name)
      }
      return toast(`${p.name} לא נמצא בעסקה הזו (או שכבר הוחזר)`, 'err')
    }
    if (noSale) {
      if (type === 'exchange' && back.length && !back.some((x) => x.productId === p.id)) {
        addOut(p)
        return toast('➕ נלקח: ' + p.name)
      }
      addBackFree(p)
      toast('↩ ' + p.name)
    }
  }
  useScanTarget(onScan, true, 1)

  // ---- בדיקות לפני סיכום ----
  function problem() {
    if (!type) return 'בחר סוג פעולה'
    if ((type === 'partial' || type === 'full') && !sale) return 'בחר את העסקה'
    if (!sale && !noSale) return 'בחר עסקה, או "בלי עסקה"'
    if (type === 'full') {
      if (sale.voided) return 'העסקה כבר בוטלה'
      if (card) return 'ביטול עסקת אשראי כבוי כרגע'
      if (returnedQty(sale.id).size) return 'על העסקה הזו כבר בוצעו החזרות — אפשר רק להחזיר את מה שנשאר'
    } else {
      if (!back.some((l) => l.qty > 0)) return 'סמן מה חוזר'
      if (type === 'exchange' && !out.length) return 'סרוק / בחר את המוצר שנלקח במקום'
      for (const l of out) if (l.qty > stockOf(l.productId) && !l.general) return `אין מספיק מלאי של ${l.name} (${stockOf(l.productId)})`
      if (!pay && diff !== 0) return diff > 0 ? 'בחר איך הלקוח משלם את ההפרש' : 'בחר איך מחזירים ללקוח'
      if (pay === 'wallet' && !customer) return 'בחר את הארנק של הלקוח'
      if (pay === 'wallet' && diff > 0) {
        const c = walletCanPay(customer, diff)
        if (!c.ok) return c.why
      }
      if (pay === 'terminal' && !term.confirmation.trim()) return 'חסר מספר אישור מהמסופון'
    }
    if (!reason.trim()) return 'חסרה סיבה'
    return ''
  }
  function toSummary() {
    const pr = problem()
    if (pr) return toast(pr, 'err')
    setStep('summary')
  }
  function confirm() {
    if (busy) return
    const pr = problem()
    if (pr) return toast(pr, 'err')
    let approvedBy = null
    if (!allowed) {
      const m = get('user', mgr.id)
      if (!m || m.role !== 'manager' || hashPin(mgr.pin) !== m.pinHash) return toast('אין לך הרשאה לפעולה הזו — צריך קוד מנהל נכון', 'err')
      approvedBy = m.id
    }
    setBusy(true)
    if (type === 'full') {
      cancelSale(sale, { userId: user.id, reason: reason.trim(), approvedBy, damaged: back.filter((l) => l.damaged).map((l) => l.productId) })
      if (sale.payment === 'cash') openDrawer()
      toast(`✓ העסקה בוטלה${sale.payment === 'wallet' ? ' — הכסף חזר לארנק' : sale.payment === 'cash' ? ` — להחזיר ללקוח ${money(sale.total)} במזומן` : ''}`)
      return onClose()
    }
    doReturn({
      type,
      sale,
      back: back.filter((l) => l.qty > 0).map(({ key, max, ...l }) => l),
      out: out.map(({ key, ...l }) => l),
      payment: pay || 'even',
      customerId: custId || sale?.customerId || null,
      userId: user.id,
      reason: reason.trim(),
      approvedBy,
      terminal: pay === 'terminal' ? { ...term, amount: diff } : null,
      yeshiva: pay === 'yeshiva' ? { ...sale.yeshiva } : null,
    })
    if (pay === 'cash') openDrawer()
    toast(diff > 0 ? `✓ בוצע — הלקוח שילם ${money(diff)}` : diff < 0 ? `✓ בוצע — הוחזר ללקוח ${money(-diff)}${pay === 'wallet' ? ' לארנק' : pay === 'cash' ? ' במזומן' : ''}` : '✓ ההחלפה בוצעה')
    onClose()
  }

  const managers = list('user').filter((u) => u.active !== false && u.role === 'manager')

  // =================== מסך סיכום ===================
  if (step === 'summary')
    return (
      <Modal title={`סיכום — ${t.icon} ${t.label}`} onClose={onClose}>
        {sale && (
          <p className="muted">
            עסקה מס׳ <b>{saleNo(sale)}</b> מ-{fmtDT(sale.createdAt)} · שולמה ב{paymentLabel(sale.payment)} · {money(sale.total)}
            {custName(sale.customerId) ? ` · ${custName(sale.customerId)}` : ''}
          </p>
        )}
        <div className="two-col">
          <div className="card">
            <h4>↩ חוזר לחנות</h4>
            {back
              .filter((l) => l.qty > 0)
              .map((l) => (
                <div key={l.key} className="sum-row">
                  <span>
                    {l.name} ×{l.qty} {l.damaged && <span className="tag st-open">פגום — לפחת, לא למלאי</span>}
                  </span>
                  <span>{money(l.qty * l.price)}</span>
                </div>
              ))}
            <div className="sum-row total">
              <span>סה״כ חוזר</span>
              <span>{money(type === 'full' ? fullTotal : backTotal)}</span>
            </div>
          </div>
          {type === 'exchange' && (
            <div className="card">
              <h4>➕ נלקח במקום</h4>
              {out.map((l) => (
                <div key={l.key} className="sum-row">
                  <span>
                    {l.name} ×{l.qty}
                  </span>
                  <span>{money(l.qty * l.price)}</span>
                </div>
              ))}
              <div className="sum-row total">
                <span>סה״כ נלקח</span>
                <span>{money(outTotal)}</span>
              </div>
            </div>
          )}
        </div>
        <div className={'ret-diff ' + (type === 'full' || diff < 0 ? 'refund' : diff > 0 ? 'pay' : '')}>
          {type === 'full'
            ? sale.payment === 'wallet'
              ? `${money(fullTotal)} יחזרו לארנק של ${custName(sale.customerId)}`
              : sale.payment === 'yeshiva'
                ? `${money(fullTotal)} יורדים מחוב הישיבה`
                : `להחזיר ללקוח ${money(fullTotal)} במזומן`
            : diff > 0
              ? `נשאר לשלם: ${money(diff)} — ${options.find((o) => o[0] === pay)?.[1] || ''}`
              : diff < 0
                ? `להחזיר ללקוח: ${money(-diff)} — ${options.find((o) => o[0] === pay)?.[1] || ''}`
                : 'החלפה בלי הפרש — אין תשלום ואין החזר'}
          {pay === 'wallet' && customer && <div className="small">ארנק: {customer.name} · יתרה אחרי: {money(round2(balanceOf(customer.id) - diff))}</div>}
        </div>
        <p>
          <b>סיבה:</b> {reason}
        </p>
        {!allowed && (
          <div className="card">
            <b>🔐 אין לך הרשאה ל"{t.label}" — צריך אישור מנהל</b>
            <div className="row gap-s">
              <select value={mgr.id} onChange={(e) => setMgr({ ...mgr, id: e.target.value })}>
                <option value="">— מנהל —</option>
                {managers.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.name}
                  </option>
                ))}
              </select>
              <input type="password" inputMode="numeric" placeholder="קוד מנהל" value={mgr.pin} onChange={(e) => setMgr({ ...mgr, pin: e.target.value.replace(/\D/g, '') })} dir="ltr" />
            </div>
          </div>
        )}
        <div className="row gap-s modal-actions">
          <button className="btn" onClick={() => setStep('edit')}>
            → חזרה לעריכה
          </button>
          <button className="btn primary big grow" disabled={busy} onClick={confirm}>
            ✓ אני מאשר — בצע
          </button>
        </div>
      </Modal>
    )

  // =================== מסך עריכה ===================
  return (
    <Modal title="↩ החזרות, החלפות וביטולים" onClose={onClose} wide>
      <div className="ret-types">
        {Object.entries(RET_TYPES).map(([k, x]) => (
          <button key={k} className={'ret-type' + (type === k ? ' on' : '')} onClick={() => pickType(k)}>
            <b>
              {x.icon} {x.label}
            </b>
            <small>{x.desc}</small>
            {!can(user, x.perm) && <small className="warn">🔐 באישור מנהל</small>}
          </button>
        ))}
      </div>

      {type && !sale && !noSale && <SalePicker type={type} onPick={pickSale} onNoSale={type === 'return' || type === 'exchange' ? () => setNoSale(true) : null} />}

      {type && (sale || noSale) && (
        <>
          <div className="row gap-s wrap" style={{ alignItems: 'center', margin: '8px 0' }}>
            {sale ? (
              <span className="pill">
                עסקה {saleNo(sale)} · {fmtDT(sale.createdAt)} · {paymentLabel(sale.payment)} · {money(sale.total)}
                {custName(sale.customerId) ? ` · ${custName(sale.customerId)}` : ''}
              </span>
            ) : (
              <span className="pill">בלי עסקה מקורית — לפי המחיר הנוכחי</span>
            )}
            <button className="btn small" onClick={() => (setSale(null), setNoSale(false), setBack([]), setOut([]), setPay(''))}>
              החלף עסקה
            </button>
          </div>

          {card && (
            <div className="warn-box">
              ⚠ <b>העסקה הזו שולמה באשראי.</b> ביטול עסקה והחזר לכרטיס האשראי <b>כבויים כרגע</b>.
              <br />
              אפשר: <b>החלפה</b> במוצר אחר (ההפרש נגבה או מזוכה בנפרד), או <b>זיכוי לארנק</b> של הלקוח.
            </div>
          )}
          {sale?.voided && <div className="err">העסקה הזו כבר בוטלה.</div>}

          <div className={type === 'exchange' ? 'two-col' : ''}>
            <div className="card">
              <h4>↩ מה חוזר {sale ? '(מתוך העסקה)' : ''}</h4>
              <p className="muted small">{type === 'full' ? 'כל העסקה חוזרת.' : sale ? 'סמן כמות לכל מוצר שחוזר, או סרוק אותו.' : 'סרוק או חפש את המוצר שחוזר.'}</p>
              {!sale && <ProductFind onPick={(p) => addBackFree(p)} placeholder="חפש מוצר שחוזר" />}
              {back.map((l) => (
                <div className="line" key={l.key}>
                  <div className="line-name">
                    <b>{l.name}</b>
                    <small>
                      {money(l.price)} ליח׳{sale ? ` · נקנו ${l.max}` : ''}
                    </small>
                    {!l.general && (l.qty > 0 || type === 'full') && (
                      <label className="chk small">
                        <input type="checkbox" checked={l.damaged} onChange={(e) => setBack((b) => b.map((x) => (x === l ? { ...x, damaged: e.target.checked } : x)))} /> פגום — לא חוזר למלאי (נרשם כפחת)
                      </label>
                    )}
                  </div>
                  {type !== 'full' && (
                    <div className="qty">
                      <button onClick={() => setBack((b) => b.map((x) => (x === l ? { ...x, qty: Math.min(x.max, x.qty + 1) } : x)))}>+</button>
                      <span>{l.qty}</span>
                      <button onClick={() => setBack((b) => b.map((x) => (x === l ? { ...x, qty: Math.max(0, x.qty - 1) } : x)).filter((x) => sale || x.qty > 0))}>−</button>
                    </div>
                  )}
                  <b className="line-total">{money((type === 'full' ? l.max : l.qty) * l.price)}</b>
                </div>
              ))}
              {sale && !back.length && <Empty>כל המוצרים בעסקה הזו כבר הוחזרו</Empty>}
              <div className="sum-row total">
                <span>סה״כ חוזר</span>
                <span>{money(type === 'full' ? fullTotal : backTotal)}</span>
              </div>
            </div>

            {type === 'exchange' && (
              <div className="card">
                <h4>➕ מה נלקח במקום</h4>
                <ProductFind onPick={addOut} placeholder="סרוק / חפש את המוצר החדש" />
                {out.map((l) => (
                  <div className="line" key={l.key}>
                    <div className="line-name">
                      <b>{l.name}</b>
                      <small>
                        {money(l.price)} ליח׳ · במלאי {stockOf(l.productId)}
                      </small>
                    </div>
                    <div className="qty">
                      <button onClick={() => setOut((o) => o.map((x) => (x === l ? { ...x, qty: x.qty + 1 } : x)))}>+</button>
                      <span>{l.qty}</span>
                      <button onClick={() => setOut((o) => o.map((x) => (x === l ? { ...x, qty: x.qty - 1 } : x)).filter((x) => x.qty > 0))}>−</button>
                    </div>
                    <b className="line-total">{money(l.qty * l.price)}</b>
                  </div>
                ))}
                <div className="sum-row total">
                  <span>סה״כ נלקח</span>
                  <span>{money(outTotal)}</span>
                </div>
              </div>
            )}
          </div>

          {type !== 'full' && (back.some((l) => l.qty > 0) || out.length > 0) && (
            <>
              <div className={'ret-diff ' + (diff < 0 ? 'refund' : diff > 0 ? 'pay' : '')}>{diff > 0 ? `נשאר לשלם: ${money(diff)}` : diff < 0 ? `להחזיר ללקוח: ${money(-diff)}` : 'אין הפרש'}</div>
              {diff !== 0 && (
                <Field label={diff > 0 ? 'איך הלקוח משלם את ההפרש' : 'איך מחזירים ללקוח'}>
                  <div className="ret-pay">
                    {options.map(([k, l, ok, why]) => (
                      <button key={k} type="button" className={'btn' + (pay === k ? ' primary' : '')} disabled={!ok} title={why || ''} onClick={() => ok && setPay(k)}>
                        {l}
                        {!ok && why ? <small> ({why})</small> : null}
                      </button>
                    ))}
                  </div>
                </Field>
              )}
              {pay === 'wallet' && (
                <Field label="הארנק של הלקוח">
                  <select value={custId} onChange={(e) => setCustId(e.target.value)}>
                    <option value="">— בחר —</option>
                    {list('customer')
                      .filter((c) => c.active !== false)
                      .sort((a, b) => a.name.localeCompare(b.name, 'he'))
                      .map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name} ({money(balanceOf(c.id))})
                        </option>
                      ))}
                  </select>
                </Field>
              )}
              {pay === 'terminal' && (
                <div className="row gap-s">
                  <Field label="מס׳ אישור מהמסופון">
                    <input value={term.confirmation} onChange={(e) => setTerm({ ...term, confirmation: e.target.value })} inputMode="numeric" />
                  </Field>
                  <Field label="טלפון הקונה">
                    <input value={term.phone} onChange={(e) => setTerm({ ...term, phone: e.target.value })} inputMode="tel" dir="ltr" />
                  </Field>
                </div>
              )}
            </>
          )}

          {type === 'full' && sale && !sale.voided && !card && (
            <div className="ret-diff refund">
              {sale.payment === 'wallet' ? `${money(fullTotal)} יחזרו לארנק של ${custName(sale.customerId)}` : sale.payment === 'yeshiva' ? `${money(fullTotal)} יורדים מחוב הישיבה` : `להחזיר ללקוח ${money(fullTotal)} במזומן`}
            </div>
          )}

          <Field label="סיבה (חובה)">
            <input value={reason} onChange={(e) => setReason(e.target.value)} required placeholder="למשל: הלקוח קיבל מוצר פגום / חויב בטעות פעמיים" />
          </Field>
          <button className="btn primary big" style={{ width: '100%' }} disabled={(type === 'full' && (card || sale?.voided)) || !!sale?.voided} onClick={toSummary}>
            המשך לסיכום ←
          </button>
          {type === 'full' && card && <p className="muted small">ביטול עסקת אשראי כבוי כרגע. אפשר להשתמש ב"החלפה" או ב"החזרת מוצר" עם זיכוי לארנק.</p>}
        </>
      )}
    </Modal>
  )
}

function ProductFind({ onPick, placeholder }) {
  const [q, setQ] = useState('')
  const s = q.trim().toLowerCase()
  const res = s ? list('product').filter((p) => p.active !== false && (p.name.toLowerCase().includes(s) || productCodes(p).some((c) => c.includes(s)))).slice(0, 6) : []
  return (
    <div>
      <input
        placeholder={placeholder}
        value={q}
        onChange={(e) => setQ(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && res.length === 1) {
            e.preventDefault()
            onPick(res[0])
            setQ('')
          }
        }}
      />
      {res.length > 0 && (
        <div className="pick-list">
          {res.map((p) => (
            <button key={p.id} className="pick" onClick={() => (onPick(p), setQ(''))}>
              <span>{p.name}</span>
              <span>{money(p.price)}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

function SalePicker({ type, onPick, onNoSale }) {
  const [q, setQ] = useState('')
  const [date, setDate] = useState('')
  const s = q.trim().toLowerCase()
  const sales = useMemo(() => {
    const users = new Map(list('user', true).map((u) => [u.id, u.name]))
    return list('sale')
      .filter((x) => !x.ret && x.total > 0)
      .filter((x) => !date || new Date(x.createdAt).toLocaleDateString('sv') === date)
      .filter(
        (x) =>
          !s ||
          saleNo(x).toLowerCase().includes(s) ||
          custName(x.customerId).toLowerCase().includes(s) ||
          x.items.some((i) => String(i.name || '').toLowerCase().includes(s) || String(i.barcode || '') === s) ||
          (users.get(x.sellerId) || '').toLowerCase().includes(s)
      )
      .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))
      .slice(0, 60)
  }, [s, date])
  return (
    <div className="card">
      <h4>באיזו עסקה מדובר?</h4>
      <div className="row gap-s wrap">
        <input className="grow" placeholder="🔍 מס׳ עסקה / מוצר / שם לקוח / ברקוד" value={q} onChange={(e) => setQ(e.target.value)} autoFocus />
        <input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
        {onNoSale && (
          <button className="btn" onClick={onNoSale}>
            בלי עסקה מקורית
          </button>
        )}
      </div>
      <div className="table-wrap" style={{ maxHeight: 300 }}>
        <table>
          <tbody>
            {sales.map((x) => (
              <tr key={x.id} className={x.voided ? 'voided' : ''} style={{ cursor: x.voided ? 'default' : 'pointer' }} onClick={() => !x.voided && onPick(x)}>
                <td>
                  <b>{saleNo(x)}</b>
                </td>
                <td className="small">{fmtDT(x.createdAt)}</td>
                <td className="small">{x.items.map((i) => `${i.name}${i.qty > 1 ? ' ×' + i.qty : ''}`).join(', ')}</td>
                <td>{custName(x.customerId) || '—'}</td>
                <td>
                  {paymentLabel(x.payment)}
                  {isCard(x) && ' 💳'}
                </td>
                <td>
                  <b>{money(x.total)}</b>
                  {x.voided && <small className="neg"> בוטלה</small>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {!sales.length && <Empty>לא נמצאו עסקאות</Empty>}
      </div>
    </div>
  )
}

// ---------- דוח: מי השתמש בהחזרות / החלפות / ביטולים ----------
export function ReturnsReport({ sales, users }) {
  const rows = useMemo(() => {
    const by = new Map()
    const row = (id) => by.get(id) || { id, name: users.get(id) || '—', return: 0, exchange: 0, partial: 0, full: 0, refunded: 0, charged: 0 }
    for (const s of sales) {
      if (s.ret && !s.voided) {
        const x = row(s.sellerId)
        x[s.ret.type] = (x[s.ret.type] || 0) + 1
        if (s.total < 0) x.refunded = round2(x.refunded - s.total)
        else x.charged = round2(x.charged + s.total)
        by.set(s.sellerId, x)
      }
      if (s.voided && !s.ret) {
        const x = row(s.voided.by)
        x.full++
        x.refunded = round2(x.refunded + s.total)
        by.set(s.voided.by, x)
      }
    }
    return [...by.values()].sort((a, b) => b.refunded - a.refunded)
  }, [sales])
  if (!rows.length) return null
  return (
    <div className="card">
      <h3>↩ החזרות, החלפות וביטולים לפי מוכר</h3>
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>מוכר</th>
              <th>החזרות</th>
              <th>החלפות</th>
              <th>ביטול חלקי</th>
              <th>ביטול מלא</th>
              <th>הוחזר ללקוחות</th>
              <th>נגבה בהפרשים</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((x) => (
              <tr key={x.id}>
                <td>{x.name}</td>
                <td>{x.return || '—'}</td>
                <td>{x.exchange || '—'}</td>
                <td>{x.partial || '—'}</td>
                <td>{x.full || '—'}</td>
                <td>
                  <b>{money(x.refunded)}</b>
                </td>
                <td>{money(x.charged)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}
