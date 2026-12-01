// ============================================================
// תתבוס — צ'אט פנימי ודיווח תקלות
// שיחה (thread) בין מוכר / איש צוות למנהל החנות. מנהל רואה את כל השיחות.
// כל הודעה נשמרת ולא נמחקת. "נקראה" נשמר לכל משתמש (seen).
// תקלה טכנית = שיחה מסוג fault עם מסך, תיאור, צילום מסך וסטטוס (חדש / בטיפול / טופל).
// ============================================================
import { useEffect, useMemo, useRef, useState } from 'react'
import { list, get, save, getSetting, setSetting, productHasCode, productCodes } from './db.js'
import { useScanTarget } from './scan.js'
import { useVersion, toast, fmtDT, Modal, Field, Empty } from './ui.jsx'

export const SCREENS = ['קופה', 'ארנקים', 'מלאי', 'הזמנות', 'ספקים', 'ישיבה', 'דוחות', 'ספירה', 'הגדרות', 'כניסה למערכת', 'אחר']
const TOPICS = ['שאלה על מוצר', 'מוצר שלא קיים במערכת', 'שאלה למנהל', 'מלאי / מחיר', 'אחר']
const FAULT_ST = { new: 'חדש', progress: 'בטיפול', done: 'טופל' }

const isMgr = (u) => u?.role === 'manager'
const seenId = (uid, tid) => `${uid}:${tid}`

/** השיחות שהמשתמש רשאי לראות */
function myThreads(user) {
  return list('thread').filter((t) => isMgr(user) || t.createdBy === user.id || t.to === user.id)
}
function lastSeen(user, tid) {
  return get('seen', seenId(user.id, tid))?.at || ''
}
function unreadIn(user, t) {
  const since = lastSeen(user, t.id)
  return list('msg').filter((m) => m.threadId === t.id && m.from !== user.id && m.createdAt > since).length
}
export function useUnread(user) {
  const v = useVersion()
  return useMemo(() => {
    if (!user || user.self) return { n: 0, latest: null }
    let n = 0
    let latest = null
    for (const t of myThreads(user)) {
      const since = lastSeen(user, t.id)
      for (const m of list('msg')) {
        if (m.threadId !== t.id || m.from === user.id || m.createdAt <= since) continue
        n++
        if (!latest || m.createdAt > latest.createdAt) latest = m
      }
    }
    return { n, latest }
  }, [v, user?.id])
}
/** הודעה קופצת כשמגיעה הודעה חדשה */
export function useIncomingToast(user, unread, onOpen) {
  const last = useRef(null)
  useEffect(() => {
    const m = unread.latest
    if (!m) return
    if (last.current && m.createdAt > last.current) {
      toast(`💬 ${userName(m.from)}: ${m.text?.slice(0, 50) || '📎'}`)
      try {
        if (document.hidden && typeof Notification !== 'undefined' && Notification.permission === 'granted') new Notification('תתבוס — הודעה חדשה', { body: `${userName(m.from)}: ${m.text || ''}` })
      } catch {}
    }
    last.current = m.createdAt
  }, [unread.latest?.id])
}
function userName(id) {
  return get('user', id)?.name || '—'
}

function markSeen(user, t) {
  const cur = get('seen', seenId(user.id, t.id))
  const lastMsg = list('msg')
    .filter((m) => m.threadId === t.id)
    .reduce((a, m) => (m.createdAt > a ? m.createdAt : a), '')
  if (!lastMsg || (cur && cur.at >= lastMsg)) return
  save('seen', { id: seenId(user.id, t.id), userId: user.id, threadId: t.id, at: lastMsg }, { silent: false })
}

// הקטנת תמונה לפני שמירה (צילום מסך)
function shrinkImage(file, max = 1280) {
  return new Promise((res, rej) => {
    const img = new Image()
    img.onload = () => {
      const k = Math.min(1, max / Math.max(img.width, img.height))
      const c = document.createElement('canvas')
      c.width = Math.round(img.width * k)
      c.height = Math.round(img.height * k)
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height)
      res(c.toDataURL('image/jpeg', 0.7))
      URL.revokeObjectURL(img.src)
    }
    img.onerror = rej
    img.src = URL.createObjectURL(file)
  })
}
function useImagePaste(setImg) {
  return async (e) => {
    const f = [...(e.clipboardData?.files || [])].find((x) => x.type.startsWith('image/'))
    if (!f) return
    e.preventDefault()
    setImg(await shrinkImage(f))
    toast('📸 התמונה צורפה')
  }
}

// ============================================================
export function Messages({ user, lastScreen }) {
  const v = useVersion()
  const [open, setOpen] = useState(null) // threadId
  const [compose, setCompose] = useState(null) // chat | fault
  const [view, setView] = useState('all') // all | unread | chat | fault | open
  const threads = useMemo(() => {
    const msgs = list('msg')
    const lastAt = new Map()
    for (const m of msgs) if (!lastAt.has(m.threadId) || m.createdAt > lastAt.get(m.threadId)) lastAt.set(m.threadId, m.createdAt)
    return myThreads(user)
      .map((t) => ({ t, at: lastAt.get(t.id) || t.createdAt, unread: unreadIn(user, t) }))
      .filter(({ t, unread }) =>
        view === 'unread' ? unread > 0 : view === 'chat' ? t.type !== 'fault' : view === 'fault' ? t.type === 'fault' : view === 'open' ? (t.type === 'fault' ? t.status !== 'done' : !t.handled) : true
      )
      .sort((a, b) => (b.unread > 0) - (a.unread > 0) || (a.at < b.at ? 1 : -1))
  }, [v, view, user.id])

  if (open) return <Thread id={open} user={user} onBack={() => setOpen(null)} />

  return (
    <div className="page">
      <div className="page-head">
        <h2>💬 הודעות</h2>
        <div className="row gap-s wrap">
          <button className="btn primary" onClick={() => setCompose('chat')}>
            {isMgr(user) ? '+ הודעה חדשה' : '+ הודעה למנהל'}
          </button>
          <button className="btn" onClick={() => setCompose('fault')}>
            🛠 דיווח תקלה טכנית
          </button>
        </div>
      </div>
      <div className="seg wrap" style={{ marginBottom: 10 }}>
        {[
          ['all', 'הכול'],
          ['unread', 'לא נקראו'],
          ['open', 'פתוחות'],
          ['chat', 'הודעות'],
          ['fault', 'תקלות'],
        ].map(([k, l]) => (
          <button key={k} className={view === k ? 'on' : ''} onClick={() => setView(k)}>
            {l}
          </button>
        ))}
      </div>
      <div className="thread-list">
        {threads.map(({ t, at, unread }) => {
          const last = list('msg')
            .filter((m) => m.threadId === t.id)
            .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))[0]
          return (
            <button key={t.id} className={'thread-row' + (unread ? ' unread' : '')} onClick={() => setOpen(t.id)}>
              <div className="grow">
                <b>
                  {t.type === 'fault' ? '🛠 ' : ''}
                  {t.subject}
                </b>{' '}
                {t.type === 'fault' ? <span className={'tag fst-' + (t.status || 'new')}>{FAULT_ST[t.status || 'new']}</span> : t.handled ? <span className="tag st-paid">טופל</span> : null}
                <div className="muted small">
                  {userName(t.createdBy)}
                  {t.to ? ' → ' + userName(t.to) : ' → מנהל החנות'} · {last ? `${userName(last.from)}: ${last.text || '📎'}` : ''}
                </div>
              </div>
              <div className="thread-meta">
                <small className="muted">{fmtDT(at)}</small>
                {unread > 0 && <span className="unread-badge">{unread}</span>}
              </div>
            </button>
          )
        })}
      </div>
      {!threads.length && <Empty>אין הודעות</Empty>}
      {compose && (
        <Compose
          kind={compose}
          user={user}
          lastScreen={lastScreen}
          onClose={() => setCompose(null)}
          onSent={(tid) => {
            setCompose(null)
            setOpen(tid)
          }}
        />
      )}
    </div>
  )
}

function ProductAttach({ value, onChange }) {
  const [q, setQ] = useState('')
  useScanTarget(
    (code) => {
      const p = list('product').find((x) => productHasCode(x, code))
      onChange({ barcode: code, name: p?.name || '', productId: p?.id || null })
      setQ('')
      toast(p ? '📦 ' + p.name : '📦 ברקוד ' + code + ' (לא קיים במערכת)')
    },
    true,
    2
  )
  const s = q.trim().toLowerCase()
  const res = s ? list('product').filter((p) => p.name.toLowerCase().includes(s) || productCodes(p).some((c) => c.includes(s))).sort((a, b) => a.name.localeCompare(b.name, 'he')).slice(0, 8) : []
  const pick = (p) => {
    onChange({ productId: p.id, name: p.name, barcode: p.barcode || '' })
    setQ('')
  }
  if (value)
    return (
      <div className="row gap-s attached-prod">
        <span className="grow">
          📦 <b>{value.name || 'ברקוד'}</b> {value.barcode && <small className="muted">{value.barcode}</small>}
          {value.barcode && !value.productId && <small className="warn"> (לא קיים במערכת)</small>}
        </span>
        <button className="btn small" type="button" onClick={() => onChange(null)}>
          החלף / הסר
        </button>
      </div>
    )
  return (
    <div>
      <input
        placeholder="חפש מוצר מהמלאי, סרוק ברקוד, או כתוב שם (לא חובה)"
        value={q}
        onChange={(e) => setQ(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== 'Enter' || !q.trim()) return
          e.preventDefault()
          const exact = list('product').find((p) => productHasCode(p, q.trim()))
          if (exact) pick(exact)
          else if (res.length === 1) pick(res[0])
          else if (!res.length) {
            onChange(/^\d{6,}$/.test(q.trim()) ? { barcode: q.trim(), name: '', productId: null } : { name: q.trim(), barcode: '', productId: null })
            setQ('')
          }
        }}
      />
      {res.length > 0 && (
        <div className="pick-list">
          {res.map((p) => (
            <button key={p.id} type="button" className="pick" onClick={() => pick(p)}>
              <span>
                <b>{p.name}</b> <small className="muted">{p.barcode}</small>
              </span>
            </button>
          ))}
        </div>
      )}
      {s && !res.length && <p className="muted small">לא נמצא במלאי — Enter יצרף "{q.trim()}" כמוצר שלא קיים במערכת</p>}
    </div>
  )
}

export function Compose({ kind, user, lastScreen, onClose, onSent, initialProduct = null, initialTopic = null }) {
  const fault = kind === 'fault'
  const [topic, setTopic] = useState(fault ? '' : initialTopic || TOPICS[0])
  const [to, setTo] = useState('')
  const [screen, setScreen] = useState(lastScreen || 'קופה')
  const [text, setText] = useState('')
  const [product, setProduct] = useState(initialProduct)
  const [img, setImg] = useState(null)
  const [busy, setBusy] = useState(false)
  const onPaste = useImagePaste(setImg)
  const others = list('user').filter((u) => u.active !== false && u.id !== user.id)
  const subject = fault ? `תקלה ב${screen}` : topic
  function send() {
    if (busy) return
    if (!text.trim()) return toast(fault ? 'חסר: תיאור התקלה' : 'חסר: תוכן ההודעה', 'err')
    if (isMgr(user) && !fault && !to) return toast('חסר: למי לשלוח', 'err')
    setBusy(true)
    const t = save('thread', {
      type: fault ? 'fault' : 'chat',
      subject,
      createdBy: user.id,
      to: isMgr(user) && !fault ? to : null,
      ...(fault ? { status: 'new', screen } : {}),
    })
    save('msg', { threadId: t.id, from: user.id, text: text.trim(), ...(product ? { product } : {}), ...(img ? { image: img } : {}) })
    markSeen(user, t)
    toast(fault ? '🛠 התקלה דווחה למנהל' : '💬 נשלח')
    onSent(t.id)
  }
  return (
    <Modal title={fault ? '🛠 דיווח תקלה טכנית' : '💬 הודעה חדשה'} onClose={onClose}>
      {fault ? (
        <Field label="באיזה מסך זה קרה">
          <select value={screen} onChange={(e) => setScreen(e.target.value)}>
            {SCREENS.map((s) => (
              <option key={s}>{s}</option>
            ))}
          </select>
        </Field>
      ) : (
        <>
          {isMgr(user) && (
            <Field label="למי">
              <select value={to} onChange={(e) => setTo(e.target.value)} required>
                <option value="">— בחר —</option>
                {others.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.name}
                  </option>
                ))}
              </select>
            </Field>
          )}
          <Field label="נושא">
            <div className="seg wrap">
              {TOPICS.map((x) => (
                <button key={x} type="button" className={topic === x ? 'on' : ''} onClick={() => setTopic(x)}>
                  {x}
                </button>
              ))}
            </div>
          </Field>
          <Field label="מוצר / ברקוד">
            <ProductAttach value={product} onChange={setProduct} />
          </Field>
        </>
      )}
      <Field label={fault ? 'מה קרה? (חובה)' : 'הודעה'}>
        <textarea rows={4} value={text} onChange={(e) => setText(e.target.value)} onPaste={onPaste} autoFocus placeholder={fault ? 'מה עשית, מה ציפית שיקרה, ומה קרה בפועל' : ''} />
      </Field>
      <ImageAttach img={img} setImg={setImg} hint={fault} />
      <button className="btn primary big" style={{ width: '100%' }} disabled={busy} onClick={send}>
        ✓ שלח
      </button>
    </Modal>
  )
}

function ImageAttach({ img, setImg, hint }) {
  const ref = useRef(null)
  return (
    <div className="row gap-s wrap" style={{ alignItems: 'center', margin: '6px 0' }}>
      <input
        ref={ref}
        type="file"
        accept="image/*"
        hidden
        onChange={async (e) => {
          const f = e.target.files?.[0]
          if (f) setImg(await shrinkImage(f))
          e.target.value = ''
        }}
      />
      <button type="button" className="btn small" onClick={() => ref.current?.click()}>
        📎 צרף צילום מסך / תמונה
      </button>
      {img && (
        <>
          <img src={img} alt="" style={{ height: 48, borderRadius: 6 }} />
          <button type="button" className="btn small" onClick={() => setImg(null)}>
            ✕
          </button>
        </>
      )}
      {hint && !img && <small className="muted">במחשב: Win+Shift+S לצילום, ואז Ctrl+V בתיבת הטקסט</small>}
    </div>
  )
}

function Thread({ id, user, onBack }) {
  const v = useVersion()
  const t = get('thread', id)
  const [text, setText] = useState('')
  const [img, setImg] = useState(null)
  const [product, setProduct] = useState(null)
  const [big, setBig] = useState(null)
  const [dev, setDev] = useState(false)
  const onPaste = useImagePaste(setImg)
  const endRef = useRef(null)
  const msgs = useMemo(
    () =>
      list('msg')
        .filter((m) => m.threadId === id)
        .sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1)),
    [v, id]
  )
  useEffect(() => {
    if (t) markSeen(user, t)
    endRef.current?.scrollIntoView({ block: 'end' })
  }, [msgs.length])
  if (!t) return <Empty>השיחה לא נמצאה</Empty>
  const fault = t.type === 'fault'

  function send() {
    if (!text.trim() && !img) return
    save('msg', { threadId: id, from: user.id, text: text.trim(), ...(img ? { image: img } : {}), ...(product ? { product } : {}) })
    setText('')
    setImg(null)
    setProduct(null)
  }
  function setStatus(st) {
    save('thread', { ...t, status: st, statusBy: user.id, statusAt: new Date().toISOString() })
    save('msg', { threadId: id, from: user.id, system: true, text: `סטטוס שונה ל"${FAULT_ST[st]}"` })
  }
  function toggleHandled() {
    save('thread', { ...t, handled: !t.handled, handledBy: user.id, handledAt: new Date().toISOString() })
    save('msg', { threadId: id, from: user.id, system: true, text: t.handled ? 'סומן כלא טופל' : 'סומן כטופל' })
  }

  return (
    <div className="page">
      <div className="page-head">
        <h2>
          <button className="btn small" onClick={onBack}>
            → חזרה
          </button>{' '}
          {fault ? '🛠 ' : ''}
          {t.subject}
        </h2>
        <div className="row gap-s wrap">
          {fault && isMgr(user) && (
            <>
              <div className="seg">
                {Object.entries(FAULT_ST).map(([k, l]) => (
                  <button key={k} className={(t.status || 'new') === k ? 'on' : ''} onClick={() => setStatus(k)}>
                    {l}
                  </button>
                ))}
              </div>
              <button className="btn" onClick={() => setDev(true)}>
                📤 העבר למתכנת
              </button>
            </>
          )}
          {fault && !isMgr(user) && <span className={'tag fst-' + (t.status || 'new')}>{FAULT_ST[t.status || 'new']}</span>}
          {!fault && isMgr(user) && (
            <button className={'btn' + (t.handled ? '' : ' green')} onClick={toggleHandled}>
              {t.handled ? '↩ סמן כלא טופל' : '✓ סמן כטופל'}
            </button>
          )}
        </div>
      </div>
      <div className="muted small">
        {userName(t.createdBy)} {t.to ? '→ ' + userName(t.to) : '→ מנהל החנות'} · נפתח {fmtDT(t.createdAt)}
        {fault && t.screen ? ` · מסך: ${t.screen}` : ''}
        {t.forwardedAt ? ` · הועבר למתכנת ${fmtDT(t.forwardedAt)}` : ''}
      </div>
      <div className="chat">
        {msgs.map((m) =>
          m.system ? (
            <div key={m.id} className="chat-sys">
              {userName(m.from)}: {m.text} · {fmtDT(m.createdAt)}
            </div>
          ) : (
            <div key={m.id} className={'bubble' + (m.from === user.id ? ' mine' : '')}>
              <div className="bubble-who">{userName(m.from)}</div>
              {m.text && <div className="bubble-text">{m.text}</div>}
              {m.product && (
                <div className="tag">
                  📦 {m.product.name} {m.product.barcode}
                  {m.product.barcode && !m.product.productId ? ' (לא במערכת)' : ''}
                </div>
              )}
              {m.image && <img src={m.image} alt="" className="bubble-img" onClick={() => setBig(m.image)} />}
              <div className="bubble-time">{fmtDT(m.createdAt)}</div>
            </div>
          )
        )}
        <div ref={endRef} />
      </div>
      <div className="chat-compose">
        <textarea
          rows={2}
          value={text}
          placeholder="כתוב תשובה… (Enter לשליחה, Shift+Enter לשורה חדשה)"
          onChange={(e) => setText(e.target.value)}
          onPaste={onPaste}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault()
              send()
            }
          }}
        />
        <button className="btn primary" onClick={send}>
          שלח
        </button>
      </div>
      <div className="row gap-s wrap">
        <ImageAttach img={img} setImg={setImg} />
        {!fault && (
          <div className="grow">
            <ProductAttach value={product} onChange={setProduct} />
          </div>
        )}
      </div>
      {big && (
        <Modal title="תמונה" onClose={() => setBig(null)} wide>
          <img src={big} alt="" style={{ maxWidth: '100%' }} />
        </Modal>
      )}
      {dev && <ForwardDev t={t} msgs={msgs} user={user} onClose={() => setDev(false)} />}
    </div>
  )
}

function ForwardDev({ t, msgs, user, onClose }) {
  const cfg = getSetting('dev')
  const [email, setEmail] = useState(cfg.email || 'nf5120140@gmail.com')
  const [phone, setPhone] = useState(cfg.phone || '')
  const store = getSetting('general').title || ''
  const body =
    `דיווח תקלה — תתבוס${store ? ' · ' + store : ''}\n` +
    `מסך: ${t.screen || ''}\nדווח ע"י: ${userName(t.createdBy)} · ${fmtDT(t.createdAt)}\nסטטוס: ${FAULT_ST[t.status || 'new']}\n\n` +
    msgs
      .filter((m) => !m.system)
      .map((m) => `${userName(m.from)} (${fmtDT(m.createdAt)}): ${m.text || ''}${m.image ? ' [צורפה תמונה — זמינה במערכת]' : ''}`)
      .join('\n')
  function done(via) {
    setSetting('dev', { email, phone })
    save('thread', { ...t, forwardedAt: new Date().toISOString(), forwardedBy: user.id, ...(t.status === 'new' || !t.status ? { status: 'progress' } : {}) })
    save('msg', { threadId: t.id, from: user.id, system: true, text: 'הועבר למתכנת ב' + via })
    onClose()
  }
  const wa = phone.replace(/\D/g, '').replace(/^0/, '972')
  return (
    <Modal title="📤 העברת התקלה למתכנת" onClose={onClose} small>
      <Field label="מייל המתכנת">
        <input value={email} onChange={(e) => setEmail(e.target.value)} dir="ltr" />
      </Field>
      <Field label="וואטסאפ המתכנת (לא חובה)">
        <input value={phone} onChange={(e) => setPhone(e.target.value)} inputMode="tel" dir="ltr" />
      </Field>
      <textarea readOnly rows={6} value={body} style={{ width: '100%' }} />
      <div className="row gap-s">
        <a className="btn primary grow" href={`mailto:${email}?subject=${encodeURIComponent('תקלה בתתבוס: ' + t.subject)}&body=${encodeURIComponent(body)}`} onClick={() => done('מייל')}>
          ✉ שלח במייל
        </a>
        {wa && (
          <a className="btn green grow" href={`https://wa.me/${wa}?text=${encodeURIComponent(body)}`} target="_blank" rel="noreferrer" onClick={() => done('וואטסאפ')}>
            וואטסאפ
          </a>
        )}
      </div>
    </Modal>
  )
}
