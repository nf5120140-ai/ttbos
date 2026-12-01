// ============================================================
// תתבוס — מסד נתונים מקומי (IndexedDB) + זיכרון + פעולות
// כל רשומה נשמרת מקומית קודם, ונכנסת לתור סנכרון (outbox).
// יתרות ומלאי מחושבים מתנועות (ledger) — כך שכמה מכשירים
// שעובדים בלי אינטרנט במקביל לא דורסים זה את זה.
// ============================================================

export const KINDS = ['product', 'customer', 'user', 'supplier', 'sale', 'wallet', 'stock', 'count', 'order', 'payment', 'setting', 'invoice', 'promo', 'device', 'kevent', 'audit', 'yledger', 'bill', 'billpay', 'thread', 'msg', 'seen']

// מצב הדגמה: ttbos.vercel.app/?demo — נתוני דוגמה, בלי שרת, במסד נפרד שלא נוגע בנתונים האמיתיים
export const DEMO = (() => {
  try {
    return new URLSearchParams(location.search).has('demo')
  } catch {
    return false
  }
})()
const DB_NAME = DEMO ? 'tatbus-demo' : 'tatbus'
let idb = null
const memFallback = { records: new Map(), outbox: new Map(), meta: new Map() }

const data = {}
KINDS.forEach((k) => (data[k] = new Map()))
const outbox = new Set()
const meta = new Map()

export const derived = { balance: new Map(), stock: new Map() }

const listeners = new Set()
let version = 0
let onChangeHook = null

export function subscribe(fn) {
  listeners.add(fn)
  return () => listeners.delete(fn)
}
export function setOnLocalChange(fn) {
  onChangeHook = fn
}

// ---------- utils ----------
export function uid() {
  try {
    return crypto.randomUUID()
  } catch {
    return 'x' + Date.now().toString(36) + Math.random().toString(36).slice(2, 10)
  }
}
export const nowIso = () => new Date().toISOString()
export const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100

export function hashPin(pin) {
  let h = 2166136261
  const s = 'tatbus:' + String(pin)
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return (h >>> 0).toString(16)
}

export function deviceId() {
  let d = null
  try {
    d = localStorage.getItem('tt_device')
  } catch {}
  if (!d) {
    d = uid()
    try {
      localStorage.setItem('tt_device', d)
    } catch {}
  }
  return d
}
export function deviceName() {
  try {
    return localStorage.getItem('tt_device_name') || 'קופה ראשית'
  } catch {
    return 'קופה ראשית'
  }
}
export function setDeviceName(n) {
  try {
    localStorage.setItem('tt_device_name', n)
  } catch {}
  emit()
}

// ---------- IndexedDB ----------
function openIdb() {
  return new Promise((res) => {
    try {
      const r = indexedDB.open(DB_NAME, 1)
      r.onupgradeneeded = () => {
        const d = r.result
        ;['records', 'outbox', 'meta'].forEach((s) => {
          if (!d.objectStoreNames.contains(s)) d.createObjectStore(s)
        })
      }
      r.onsuccess = () => res(r.result)
      r.onerror = () => res(null)
      r.onblocked = () => res(null)
    } catch {
      res(null)
    }
  })
}

function idbAll(store) {
  if (!idb) return Promise.resolve([...memFallback[store].entries()])
  return new Promise((res) => {
    try {
      const out = []
      const c = idb.transaction(store).objectStore(store).openCursor()
      c.onsuccess = () => {
        const cur = c.result
        if (cur) {
          out.push([cur.key, cur.value])
          cur.continue()
        } else res(out)
      }
      c.onerror = () => res(out)
    } catch {
      res([])
    }
  })
}

// batched write queue
let pendingWrites = { records: new Map(), outbox: new Map(), meta: new Map() }
let writeTimer = null
function queueWrite(store, key, val) {
  pendingWrites[store].set(key, val)
  if (!writeTimer) writeTimer = setTimeout(flushWrites, 30)
}
function flushWrites() {
  writeTimer = null
  const batch = pendingWrites
  pendingWrites = { records: new Map(), outbox: new Map(), meta: new Map() }
  if (!idb) {
    for (const s of Object.keys(batch))
      for (const [k, v] of batch[s]) v === undefined ? memFallback[s].delete(k) : memFallback[s].set(k, v)
    return
  }
  try {
    const tx = idb.transaction(['records', 'outbox', 'meta'], 'readwrite')
    for (const s of Object.keys(batch)) {
      const os = tx.objectStore(s)
      for (const [k, v] of batch[s]) v === undefined ? os.delete(k) : os.put(v, k)
    }
  } catch (e) {
    console.warn('idb write failed', e)
  }
}

// ---------- load ----------
export async function initDb() {
  idb = await openIdb()
  const recs = await idbAll('records')
  for (const [, r] of recs) if (r && data[r.kind]) data[r.kind].set(r.id, r)
  for (const [k] of await idbAll('outbox')) outbox.add(k)
  for (const [k, v] of await idbAll('meta')) meta.set(k, v)
  emit(false)
}

export function getMeta(k) {
  return meta.get(k)
}
export function setMeta(k, v) {
  meta.set(k, v)
  queueWrite('meta', k, v)
}

// ---------- derived ----------
function recompute() {
  const bal = new Map()
  for (const w of data.wallet.values()) {
    if (w.deleted) continue
    bal.set(w.customerId, round2((bal.get(w.customerId) || 0) + Number(w.amount || 0)))
  }
  const st = new Map()
  for (const m of data.stock.values()) {
    if (m.deleted) continue
    st.set(m.productId, round2((st.get(m.productId) || 0) + Number(m.qty || 0)))
  }
  derived.balance = bal
  derived.stock = st
}

function emit(local = false) {
  version++
  recompute()
  listeners.forEach((f) => f(version))
  if (local && onChangeHook) onChangeHook()
}

// ---------- read ----------
export function list(kind, includeDeleted = false) {
  const arr = [...data[kind].values()]
  return includeDeleted ? arr : arr.filter((r) => !r.deleted)
}
export function get(kind, id) {
  const r = data[kind].get(id)
  return r && !r.deleted ? r : null
}
/** כולל רשומות שנמחקו — לדוחות על מוצרים / בחורים שכבר לא קיימים */
export function getAny(kind, id) {
  return data[kind].get(id) || null
}
export const balanceOf = (cid) => derived.balance.get(cid) || 0
export const stockOf = (pid) => derived.stock.get(pid) || 0
export const outboxSize = () => outbox.size

// ---------- write (local) ----------
function putLocal(kind, rec) {
  data[kind].set(rec.id, rec)
  const key = kind + ':' + rec.id
  queueWrite('records', key, rec)
  outbox.add(key)
  queueWrite('outbox', key, 1)
}

export function save(kind, obj, { silent = false } = {}) {
  const rec = { ...obj, kind, id: obj.id || uid(), updatedAt: nowIso(), device: deviceId() }
  if (!rec.createdAt) rec.createdAt = rec.updatedAt
  putLocal(kind, rec)
  if (!silent) emit(true)
  return rec
}
export function saveMany(items) {
  const out = items.map(([kind, obj]) => save(kind, obj, { silent: true }))
  emit(true)
  return out
}
export function remove(kind, id) {
  const r = data[kind].get(id)
  if (!r) return
  save(kind, { ...r, deleted: true })
}

// ---------- sync hooks ----------
export function outboxRows(limit = 400) {
  const rows = []
  for (const key of outbox) {
    const i = key.indexOf(':')
    const kind = key.slice(0, i)
    const id = key.slice(i + 1)
    const r = data[kind]?.get(id)
    if (!r) {
      outbox.delete(key)
      queueWrite('outbox', key, undefined)
      continue
    }
    rows.push({ key, row: { kind, id, data: r, updated_at: r.updatedAt, deleted: !!r.deleted, device: r.device } })
    if (rows.length >= limit) break
  }
  return rows
}
export function markPushed(entries) {
  for (const { key, row } of entries) {
    const i = key.indexOf(':')
    const cur = data[key.slice(0, i)]?.get(key.slice(i + 1))
    // only clear if not modified again since snapshot
    if (!cur || cur.updatedAt === row.updated_at) {
      outbox.delete(key)
      queueWrite('outbox', key, undefined)
    }
  }
  emit(false)
}
export function applyRemote(rows) {
  let changed = false
  for (const row of rows) {
    const kind = row.kind
    if (!data[kind]) continue
    const remote = { ...row.data, kind, id: row.id, deleted: !!row.deleted }
    const local = data[kind].get(row.id)
    if (local && local.updatedAt > remote.updatedAt) continue
    if (local && local.updatedAt === remote.updatedAt && !!local.deleted === remote.deleted) continue
    data[kind].set(row.id, remote)
    queueWrite('records', kind + ':' + row.id, remote)
    changed = true
  }
  if (changed) emit(false)
  return changed
}
export function wipeLocal() {
  KINDS.forEach((k) => data[k].clear())
  outbox.clear()
  meta.clear()
  if (idb) {
    try {
      const tx = idb.transaction(['records', 'outbox', 'meta'], 'readwrite')
      ;['records', 'outbox', 'meta'].forEach((s) => tx.objectStore(s).clear())
    } catch {}
  } else Object.values(memFallback).forEach((m) => m.clear())
  emit(false)
}

// ============================================================
// פעולות עסקיות
// ============================================================

export function unitPrice(product, staff) {
  if (staff && product.staffPrice !== '' && product.staffPrice != null) return Number(product.staffPrice)
  return Number(product.price || 0)
}

/** בונה את כל הרשומות של מכירה (בלי לשמור). items: [{productId, name, qty, price, cost}] */
/** תוספת אשראי: אחוז מההגדרות לפי אמצעי התשלום (0 = אין) */
export function creditSurchargePct(payment) {
  const n = getSetting('nedarim') || {}
  const pct = Number(n.surchargePct) || 0
  if (pct <= 0) return 0
  if (payment === 'credit') return pct
  if (payment === 'terminal' && n.surchargeTerminal) return pct
  return 0
}
export const surchargeOf = (total, pct) => round2((Number(total) * (Number(pct) || 0)) / 100)

export function buildSale({ items, customerId, payment, discountPct, sellerId, staff, received, extra = {}, promoDiscounts = [] }) {
  const subtotal = round2(items.reduce((s, i) => s + i.qty * i.price, 0))
  const promoTotal = round2(promoDiscounts.reduce((s, d) => s + Number(d.amount || 0), 0))
  const afterPromo = round2(subtotal - promoTotal)
  const pctDiscount = round2((afterPromo * (Number(discountPct) || 0)) / 100)
  const discount = round2(promoTotal + pctDiscount)
  const base = round2(subtotal - discount)
  const surchargePct = creditSurchargePct(payment)
  const surcharge = surchargeOf(base, surchargePct)
  const total = round2(base + surcharge)
  const saleId = uid()
  const now = nowIso()
  const ops = [
    [
      'sale',
      {
        id: saleId,
        items,
        subtotal,
        discountPct: Number(discountPct) || 0,
        discount,
        promoDiscounts,
        ...(surcharge ? { surchargePct, surcharge } : {}),
        total,
        payment,
        customerId: customerId || null,
        sellerId,
        staff: !!staff,
        received: payment === 'cash' ? Number(received) || total : null,
        deviceName: deviceName(),
        device: deviceId(),
        createdAt: now,
        ...extra,
      },
    ],
  ]
  for (const it of items) if (!it.general) ops.push(['stock', { id: uid(), productId: it.productId, qty: -it.qty, reason: 'sale', ref: saleId, userId: sellerId, createdAt: now }])
  if (payment === 'wallet' && customerId)
    ops.push(['wallet', { id: uid(), customerId, amount: -total, type: 'purchase', ref: saleId, userId: sellerId, createdAt: now }])
  return { id: saleId, total, ops }
}

// ---------- ארנק: מסגרת מינוס ----------
/** כמה מותר לרדת מתחת לאפס. 0 = בלי מינוס. Infinity = בלי הגבלה (הגדרה ישנה, בלי מסגרת) */
export function minusLimitOf(c) {
  if (!c?.allowNegative) return 0
  const n = c.creditLimit
  if (n === '' || n == null) return Infinity
  return Math.max(0, Number(n) || 0)
}
/** האם אפשר לחייב את הארנק בסכום הזה */
export function walletCanPay(c, amount) {
  if (!c) return { ok: false, why: 'לא נבחר ארנק' }
  if (c.walletOff) return { ok: false, why: 'הארנק של ' + c.name + ' לא פעיל' }
  const bal = balanceOf(c.id)
  const lim = minusLimitOf(c)
  if (round2(bal - amount) >= -lim) return { ok: true }
  if (lim === 0) return { ok: false, why: `אין מספיק יתרה (${bal.toFixed(2)} ₪)` }
  return { ok: false, why: `חריגה ממסגרת המינוס (${lim} ₪). יתרה: ${bal.toFixed(2)} ₪` }
}

// ---------- החזרות, החלפות וביטולים ----------
export const saleNo = (s) => String(s?.id || '').replace(/-/g, '').slice(0, 6).toUpperCase()
/** כמה כבר הוחזר מכל שורה בעסקה (לפי productId) */
export function returnedQty(saleId) {
  const m = new Map()
  for (const s of data.sale.values()) {
    if (s.deleted || s.voided || s.ret?.refSaleId !== saleId) continue
    for (const it of s.items) if (it.qty < 0) m.set(it.productId, (m.get(it.productId) || 0) - it.qty)
  }
  return m
}
/**
 * החזרה / החלפה / ביטול חלקי — נרשם כ"עסקה" עם שורות בכמות שלילית (מה שחזר) וחיובית (מה שנלקח).
 * כך המלאי, הקופה, הארנק והדוחות מתעדכנים באותו רגע ובאותה שיטה כמו מכירה.
 * damaged — מוצר שחזר פגום: נכנס ויוצא מיד כפחת ("הוחזר פגום"), לא חוזר למלאי למכירה.
 */
export function doReturn({ type, sale = null, back = [], out = [], payment, customerId = null, userId, reason, approvedBy = null, terminal = null, yeshiva = null }) {
  const items = [...back.map((l) => ({ ...l, qty: -Math.abs(l.qty) })), ...out.map((l) => ({ ...l, qty: Math.abs(l.qty) }))]
  const backTotal = round2(back.reduce((a, l) => a + l.qty * l.price, 0))
  const outTotal = round2(out.reduce((a, l) => a + l.qty * l.price, 0))
  const r = buildSale({
    items: items.map(({ damaged, ...i }) => ({ ...i, ...(damaged ? { damaged: true } : {}) })),
    customerId,
    payment,
    discountPct: 0,
    sellerId: userId,
    extra: {
      ret: { type, refSaleId: sale?.id || null, refNo: sale ? saleNo(sale) : '', refPayment: sale?.payment || null, reason, approvedBy, backTotal, outTotal },
      ...(terminal ? { terminal } : {}),
      ...(yeshiva ? { yeshiva } : {}),
    },
  })
  saveMany(r.ops)
  for (const l of back) if (l.damaged && !l.general) reportWaste({ productId: l.productId, qty: Math.abs(l.qty), wasteReason: 'הוחזר פגום', note: reason, userId, ref: r.id })
  audit('return', { saleId: r.id, type, refSaleId: sale?.id || null, backTotal, outTotal, total: r.total, payment, reason, approvedBy }, userId)
  return r
}
/** ביטול עסקה מלאה (לא באשראי) */
export function cancelSale(sale, { userId, reason, approvedBy = null, damaged = [] }) {
  voidSale(sale, userId, reason)
  if (approvedBy) save('sale', { ...get('sale', sale.id), voided: { ...get('sale', sale.id).voided, approvedBy } })
  for (const it of sale.items) if (!it.general && damaged.includes(it.productId)) reportWaste({ productId: it.productId, qty: it.qty, wasteReason: 'הוחזר פגום', note: reason, userId, ref: sale.id })
  audit('sale_cancel', { saleId: sale.id, total: sale.total, payment: sale.payment, reason, approvedBy }, userId)
}

// ---------- פחת ולקיחה ללא תשלום ----------
export const WASTE_REASONS = ['נפל מהמדף', 'התפוצץ', 'עבר תאריך', 'אחר']
export function wasteReasons() {
  const r = getSetting('waste').reasons
  return Array.isArray(r) && r.length ? r : WASTE_REASONS
}
function stockOut(kindReason, { productId, qty, note, userId, ...extra }) {
  const p = get('product', productId)
  const n = Number(qty)
  const unitCost = Number(p?.cost) || 0
  return save('stock', {
    productId,
    qty: -n,
    reason: kindReason,
    userId,
    note: String(note || '').trim(),
    productName: p?.name || '',
    barcode: p?.barcode || '',
    unitCost,
    totalCost: round2(unitCost * n),
    stockBefore: stockOf(productId),
    deviceName: deviceName(),
    ...extra,
  })
}
/** דיווח פחת — עלות היחידה נשמרת ברגע הדיווח */
export function reportWaste({ productId, qty, wasteReason, note, userId, ref = null }) {
  return stockOut('waste', { productId, qty, note, userId, wasteReason, ...(ref ? { ref } : {}) })
}
/** לקיחה ללא תשלום ע"י עובד — רק עם אישור מנהל */
export function freeTake({ productId, qty, takenBy, note, userId, approvedBy, approveMethod }) {
  if (!approvedBy) throw new Error('חסר אישור מנהל')
  return stockOut('free', { productId, qty, note, userId, takenBy, approvedBy, approveMethod })
}

// ---------- חשבונות ספקים ----------
const todayIso = () => {
  const d = new Date()
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10)
}
export function addDays(iso, n) {
  const d = new Date((iso || todayIso()) + 'T12:00:00')
  d.setDate(d.getDate() + (Number(n) || 0))
  return d.toISOString().slice(0, 10)
}
/** חשבונית / תעודה לתשלום לספק */
export function addBill({ supplierId, number = '', date, amount, dueDate, note = '', invoiceId = null, userId }) {
  const sup = get('supplier', supplierId)
  const d = date || todayIso()
  return save('bill', {
    supplierId,
    supplierName: sup?.name || '',
    number: String(number || '').trim(),
    date: d,
    amount: round2(amount),
    dueDate: dueDate || addDays(d, sup?.payDays ?? 30),
    note,
    invoiceId,
    userId,
  })
}
/** כמה שולם על חשבונית (בלי תשלומים שבוטלו) */
export function billPaid(billId) {
  let t = 0
  for (const p of data.billpay.values()) if (!p.deleted && !p.voided && p.billId === billId) t += Number(p.amount) || 0
  return round2(t)
}
export function billStatus(b) {
  const paid = billPaid(b.id)
  const left = round2(b.amount - paid)
  const st = b.voided ? 'void' : left <= 0 ? 'paid' : paid > 0 ? 'partial' : 'open'
  const overdue = (st === 'open' || st === 'partial') && b.dueDate && b.dueDate < todayIso()
  return { paid, left: Math.max(0, left), st, overdue }
}
/** תשלום לספק. payer: shop | yeshiva. כשהישיבה שילמה — נרשם גם בחשבון מול הישיבה */
export function payBill({ bill, amount, date, method = '', ref = '', note = '', payer = 'shop', userId }) {
  const id = uid()
  const ops = [
    ['billpay', { id, billId: bill.id, supplierId: bill.supplierId, amount: round2(amount), date: date || todayIso(), method, ref, note, payer, userId, deviceName: deviceName() }],
  ]
  if (payer === 'yeshiva')
    ops.push(['yledger', { type: 'supplier_paid', amount: round2(amount), date: date || todayIso(), supplier: bill.supplierName || get('supplier', bill.supplierId)?.name || '', ref: [bill.number, ref].filter(Boolean).join(' · '), note: note || 'תשלום חשבונית ספק', billPayId: id, userId, deviceName: deviceName() }])
  saveMany(ops)
  return id
}
export function voidBillPay(p, userId, reason) {
  if (p.voided) return
  const v = { by: userId, at: nowIso(), reason }
  const ops = [['billpay', { ...p, voided: v }]]
  for (const e of data.yledger.values()) if (e.billPayId === p.id && !e.voided) ops.push(['yledger', { ...e, voided: v }])
  saveMany(ops)
  audit('billpay_void', { payId: p.id, billId: p.billId, amount: p.amount, reason }, userId)
}
export function voidBill(b, userId, reason) {
  if (b.voided) return
  save('bill', { ...b, voided: { by: userId, at: nowIso(), reason } })
  audit('bill_void', { billId: b.id, supplierId: b.supplierId, amount: b.amount, number: b.number, reason }, userId)
}

// ---------- חשבון הישיבה ----------
export const YESHIVA_CATS = ['סיום', 'שבת', 'צוות משרד', 'אחר']
export function yeshivaCats() {
  const c = getSetting('yeshiva').categories
  return Array.isArray(c) && c.length ? c : YESHIVA_CATS
}
/** תנועה בחשבון מול הישיבה (לא נמחקת — תיקון = ביטול ורישום חדש) */
export function addYledger({ type, amount, note = '', supplier = '', ref = '', date = '', userId }) {
  return save('yledger', { type, amount: round2(amount), note, supplier, ref, date, userId, deviceName: deviceName() })
}
export function voidYledger(e, userId, reason = '') {
  if (e.voided) return
  save('yledger', { ...e, voided: { by: userId, at: nowIso(), reason } })
  audit('yledger_void', { entryId: e.id, type: e.type, amount: e.amount, reason }, userId)
}

/** מכירה ושמירה מיידית */
export function sell(args) {
  const r = buildSale(args)
  saveMany(r.ops)
  return { id: r.id, total: r.total }
}

export function voidSale(sale, userId, reason = '') {
  if (sale.voided) return
  const ops = [['sale', { ...sale, voided: { by: userId, at: nowIso(), reason } }]]
  for (const it of sale.items) if (!it.general) ops.push(['stock', { productId: it.productId, qty: it.qty, reason: 'void', ref: sale.id, userId }])
  if (sale.payment === 'wallet' && sale.customerId)
    ops.push(['wallet', { customerId: sale.customerId, amount: sale.total, type: 'refund', ref: sale.id, userId }])
  saveMany(ops)
}

export function buildTopup(customerId, amount, method, userId, note = '', extra = {}) {
  return [
    'wallet',
    {
      id: uid(),
      customerId,
      amount: round2(amount),
      type: 'topup',
      method,
      userId,
      note,
      deviceName: deviceName(),
      device: deviceId(),
      createdAt: nowIso(),
      ...extra,
    },
  ]
}
export function topup(customerId, amount, method, userId, note = '', extra = {}) {
  const [k, o] = buildTopup(customerId, amount, method, userId, note, extra)
  return save(k, o)
}
export function voidTopup(tx, userId) {
  if (tx.voided) return
  saveMany([
    ['wallet', { ...tx, voided: { by: userId, at: nowIso() } }],
    ['wallet', { customerId: tx.customerId, amount: -tx.amount, type: 'topup_void', method: tx.method, ref: tx.id, userId, deviceName: deviceName() }],
  ])
}

export function receiveStock(productId, qty, userId, reason = 'receive', ref = null) {
  return save('stock', { productId, qty: Number(qty), reason, ref, userId })
}
export function setStockTo(productId, actual, userId) {
  const diff = round2(Number(actual) - stockOf(productId))
  if (diff !== 0) save('stock', { productId, qty: diff, reason: 'adjust', userId })
}

// ---------- cash drawer ----------
/** כמה מזומן אמור להיות במגירה של המכשיר הזה מאז הספירה האחרונה */
export function drawerStatus(dev = deviceId()) {
  const counts = list('count')
    .filter((c) => c.device === dev)
    .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))
  const last = counts[0] || null
  const since = last ? last.createdAt : '0000'
  const opening = last ? Number(last.leftInDrawer || 0) : 0
  let cashSales = 0,
    walletSales = 0,
    creditSales = 0,
    terminalSales = 0,
    cashTopups = 0,
    terminalTopups = 0,
    salesCount = 0,
    voids = 0
  for (const s of data.sale.values()) {
    if (s.deleted || s.device !== dev) continue
    if (s.createdAt <= since) {
      // מכירה ישנה שבוטלה אחרי הספירה — הכסף יצא מהמגירה עכשיו
      if (s.voided && s.voided.at > since && s.payment === 'cash') cashSales -= s.total
      if (s.voided && s.voided.at > since && s.payment === 'terminal') terminalSales -= s.total
      continue
    }
    if (s.voided) {
      voids++
      continue
    }
    salesCount++
    if (s.payment === 'cash') cashSales += s.total
    else if (s.payment === 'credit') creditSales += s.total
    else if (s.payment === 'terminal') terminalSales += s.total
    else if (s.payment === 'wallet') walletSales += s.total
  }
  for (const w of data.wallet.values()) {
    if (w.deleted || w.createdAt <= since || w.device !== dev) continue
    if (w.type !== 'topup' && w.type !== 'topup_void') continue
    if (w.method === 'cash') cashTopups += w.amount
    if (w.method === 'terminal') terminalTopups += w.amount
  }
  return {
    last,
    opening,
    cashSales: round2(cashSales),
    walletSales: round2(walletSales),
    cashTopups: round2(cashTopups),
    creditSales: round2(creditSales),
    terminalSales: round2(terminalSales),
    terminalTopups: round2(terminalTopups),
    terminalExpected: round2(terminalSales + terminalTopups),
    salesCount,
    voids,
    expected: round2(opening + cashSales + cashTopups),
  }
}

// ---------- first-run ----------
export function ensureDefaultManager() {
  if (list('user').length === 0) {
    save('user', {
      name: 'מנהל',
      pinHash: hashPin('1234'),
      role: 'manager',
      active: true,
      perms: { void: true, topup: true, discount: true, reports: true },
    })
  }
}

// ---------- הגדרות משותפות (מסונכרנות) ----------
export function getSetting(id) {
  return get('setting', id) || {}
}
export function setSetting(id, values) {
  const cur = data.setting.get(id) || { id }
  return save('setting', { ...cur, ...values, id })
}

// ---------- תשלום אשראי (נדרים פלוס) ----------
/** יוצר רשומת תשלום ממתין. ops = הרשומות שייכתבו כשהתשלום יאושר */
export function createPendingPayment({ purpose, amount, ops, customerId, userId, comment = '' }) {
  return save('payment', {
    purpose,
    comment: String(comment).slice(0, 120),
    amount: round2(amount),
    ops,
    customerId: customerId || null,
    userId: userId || null,
    status: 'pending',
    deviceName: deviceName(),
  })
}
/** הדפדפן קיבל אישור מהאייפרם — רושמים את הפעולות מיד (אותם מזהים כמו בשרת, כך שאין כפילות) */
export function commitPaymentClientSide(paymentId, resp) {
  const p = data.payment.get(paymentId)
  if (!p) return
  const ops = (p.ops || []).map(([k, o]) => [k, { ...o }])
  ops.push([
    'payment',
    {
      ...p,
      status: p.status === 'paid' ? 'paid' : 'client_ok',
      clientResponse: { Confirmation: resp?.Confirmation || '', LastNum: resp?.LastNum || '', ID: resp?.ID || resp?.TransactionId || '' },
    },
  ])
  saveMany(ops)
}
export function markPaymentFailed(paymentId, message) {
  const p = data.payment.get(paymentId)
  if (p && p.status === 'pending') save('payment', { ...p, status: 'failed', error: message || '' })
}
/** מנהל בדק בנדרים פלוס שהתשלום התקבל — רושם ידנית */
export function approvePaymentManually(paymentId, userId) {
  const p = data.payment.get(paymentId)
  if (!p) return
  const ops = (p.ops || []).map(([k, o]) => [k, { ...o, verified: true, manualBy: userId }])
  ops.push(['payment', { ...p, status: 'paid', manualBy: userId, manualAt: nowIso() }])
  saveMany(ops)
}
export function dismissPayment(paymentId, userId) {
  const p = data.payment.get(paymentId)
  if (p) save('payment', { ...p, status: 'dismissed', dismissedBy: userId })
}

// ---- ברקודים: למוצר יש ברקוד ראשי + ברקודים נוספים (למשל לכל מידה/טעם) ----
export const normCode = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\.0+$/, '')
    .replace(/[^0-9A-Za-z]/g, '')
    .replace(/^0+(?=\d)/, '')
    .toUpperCase()
export function sameCode(a, b) {
  const x = normCode(a)
  return !!x && x === normCode(b)
}
export function productCodes(p) {
  return [p?.barcode, ...(Array.isArray(p?.barcodes) ? p.barcodes : [])].map((c) => String(c ?? '').trim()).filter(Boolean)
}
export function productHasCode(p, code) {
  return productCodes(p).some((c) => sameCode(c, code))
}
export function splitCodes(v) {
  return String(v ?? '')
    .split(/[\s,;|]+/)
    .map((x) => x.trim().replace(/\.0+$/, ''))
    .filter(Boolean)
}

/** מחיקת כל הנתונים המקומיים במכשיר (מעבר לחנות אחרת). הנתונים בשרת לא נפגעים */
export async function resetLocalData() {
  for (const k of Object.keys(data)) data[k].clear()
  outbox.clear()
  meta.clear()
  pendingWrites = { records: new Map(), outbox: new Map(), meta: new Map() }
  for (const s of Object.keys(memFallback)) memFallback[s].clear()
  if (idb)
    await new Promise((res) => {
      try {
        const tx = idb.transaction(['records', 'outbox', 'meta'], 'readwrite')
        ;['records', 'outbox', 'meta'].forEach((s) => tx.objectStore(s).clear())
        tx.oncomplete = () => res()
        tx.onerror = () => res()
      } catch {
        res()
      }
    })
  emit(false)
}

// ---------- ברקודים קצרים / משובשים ----------
export const digitsOf = (v) => String(v ?? '').replace(/\.0+$/, '').replace(/\D/g, '')

/** ברקוד תקני (EAN-8 / UPC-A / EAN-13 / GTIN-14) עם ספרת ביקורת נכונה */
export function gtinValid(code) {
  const d = digitsOf(code)
  if (![8, 12, 13, 14].includes(d.length) || d !== String(code).trim()) return false
  let sum = 0
  for (let i = d.length - 2, w = 3; i >= 0; i--, w = w === 3 ? 1 : 3) sum += Number(d[i]) * w
  return (10 - (sum % 10)) % 10 === Number(d[d.length - 1])
}

/**
 * מוצרים עם ברקוד "דומה": אחד הוא סוף של השני (ברקוד חתוך, למשל 8753111 מול 7290008753111),
 * או ש-5 הספרות האחרונות זהות. לא כולל התאמה מדויקת.
 */
export function similarProducts(code, exceptId = null) {
  const d = digitsOf(code)
  if (d.length < 5) return []
  const out = []
  for (const p of list('product')) {
    if (p.id === exceptId) continue
    for (const c of productCodes(p)) {
      const cd = digitsOf(c)
      if (!cd || cd.replace(/^0+/, '') === d.replace(/^0+/, '')) continue
      const suffix = cd.length >= 5 && (d.endsWith(cd) || cd.endsWith(d))
      if (suffix || cd.slice(-5) === d.slice(-5)) {
        out.push({ p, code: c, why: suffix ? 'suffix' : 'last5' })
        break
      }
    }
  }
  return out.sort((a, b) => (a.why === b.why ? 0 : a.why === 'suffix' ? -1 : 1))
}

/** יומן שינויים (מיזוג / תיקון ברקוד / מחיקה) */
export function audit(action, details, userId) {
  return save('audit', { action, ...details, userId: userId || null })
}

/** תיקון ברקוד: מחליף את הברקוד הדומה (הקצר / המשובש) בברקוד החדש */
export function fixBarcode(productId, oldCode, newCode, userId) {
  const p = get('product', productId)
  if (!p) return null
  const extras = (p.barcodes || []).filter((c) => c !== oldCode)
  const patch = p.barcode === oldCode || !p.barcode ? { barcode: newCode, barcodes: extras } : { barcodes: [...extras, newCode] }
  const rec = save('product', { ...p, ...patch })
  audit('barcode_fix', { productId, productName: p.name, oldCode, newCode }, userId)
  return rec
}

/**
 * מיזוג מוצרים: המלאי של המוצר המוסר עובר למוצר שנשאר, שדות חסרים מושלמים,
 * והמוצר המוסר נמחק. המכירות הישנות נשארות בדוחות (עם השם ששמור בהן).
 */
export function mergeProducts(keepId, dropId, userId, { keepDropCode = false } = {}) {
  const keep = get('product', keepId)
  const drop = get('product', dropId)
  if (!keep || !drop || keepId === dropId) return null
  const moved = stockOf(dropId)
  if (moved !== 0) {
    save('stock', { productId: dropId, qty: -moved, reason: 'merge_out', ref: keepId, userId })
    save('stock', { productId: keepId, qty: moved, reason: 'merge_in', ref: dropId, userId })
  }
  const fill = {}
  for (const k of ['cost', 'price', 'staffPrice', 'supplierId', 'category', 'img', 'minStock', 'priceGroup'])
    if ((keep[k] === '' || keep[k] == null || keep[k] === 0 || (k === 'category' && keep[k] === 'כללי')) && drop[k] !== '' && drop[k] != null) fill[k] = drop[k]
  const codes = keepDropCode ? productCodes(drop).filter((c) => !productCodes(keep).includes(c)) : []
  save('product', { ...keep, ...fill, ...(codes.length ? { barcodes: [...(keep.barcodes || []), ...codes] } : {}) })
  remove('product', dropId)
  audit('merge', { productId: keepId, productName: keep.name, droppedId: dropId, droppedName: drop.name, droppedCodes: productCodes(drop), stockMoved: moved }, userId)
  return get('product', keepId)
}

/** זוגות מוצרים עם ברקודים דומים (לכלי "כפילויות ברקוד") */
export function similarPairs() {
  const seen = new Set()
  const pairs = []
  for (const p of list('product'))
    for (const c of productCodes(p))
      for (const m of similarProducts(c, p.id)) {
        const k = [p.id, m.p.id].sort().join('|')
        if (seen.has(k)) continue
        seen.add(k)
        pairs.push({ a: p, aCode: c, b: m.p, bCode: m.code, why: m.why })
      }
  return pairs
}
