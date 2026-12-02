import { useEffect, useState } from 'react'
import { DEMO, initDb, list, getSetting, setSetting, get, save, saveMany, remove, hashPin, ensureDefaultManager, deviceName, setDeviceName, wipeLocal, KINDS } from './db.js'
import { checkMember, startSync, syncNow, cloudConfigured, cloudLogin, cloudSignup, cloudResetPassword, cloudSetPassword, cloudLogout, setCloudConfig, nedarimFnUrl, sb, adminEnterStore, sendPasswordReset } from './sync.js'
import { ParentTopup } from './Credit.jsx'
import { useFingerprint, fpIdentify, fpEnroll } from './fp.js'
import { downloadKioskZip } from './kioskFiles.js'
import { downloadFpBridgeZip } from './fpBridgeFiles.js'
import { managerExit, isKioskDevice, startKioskMode, setKioskSeller, useKioskAlerts, kioskStatus, askNotifyPermission, setKioskDevice, STALE_MIN } from './kiosk.js'
import { seedDemo } from './seed.js'
import { useVersion, useSyncStatus, can, toast, confirmDlg, ToastHost, ConfirmHost, Modal, Field, Toggle, downloadFile, fmtTime, fmtDT } from './ui.jsx'
import Pos from './Pos.jsx'
import CustomerDisplay from './CustomerDisplay.jsx'
import { IS_DISPLAY, regId } from './display.js'
import { installGlobalScanner } from './scan.js'
import { SimilarHost } from './BarcodeMatch.jsx'
import { DataReset } from './DataReset.jsx'
installGlobalScanner()
import { listMembers, addMember, removeMember } from './members.js'
import { vfdCfg, setVfdCfg, vfdPick, vfdTest, vfdSupported } from './vfd.js'
import { drawerCfg, setDrawerCfg, drawerPick, openDrawer, drawerSupported, scanDrawer } from './drawer.js'
import { Customers, Inventory, Orders } from './Manage.jsx'
import { Reports, CashCount } from './Reports.jsx'
import { Yeshiva } from './Yeshiva.jsx'
import { Suppliers, useOverdueCount } from './Suppliers.jsx'
import { Messages, useUnread, useIncomingToast } from './Messages.jsx'
import { installEnterNav } from './enterNav.js'
installEnterNav()

const TOPUP_ID = (() => {
  try {
    return new URLSearchParams(location.search).get('topup')
  } catch {
    return null
  }
})()

export default function App() {
  if (IS_DISPLAY) return <CustomerDisplay />
  if (TOPUP_ID) return <ParentTopup customerId={TOPUP_ID} />
  return <KioskApp />
}

function KioskApp() {
  const [ready, setReady] = useState(false)
  const [user, setUser] = useState(null)
  const [tab, setTab] = useState('pos')
  const sync = useSyncStatus()
  useVersion()
  const kiosk = useKioskAlerts(ready && user?.role === 'manager')
  const [exitAsk, setExitAsk] = useState(false)
  const overdue = useOverdueCount()
  const unread = useUnread(user)
  useIncomingToast(user, unread)
  const [lastScreen, setLastScreen] = useState('קופה')
  const [menu, setMenu] = useState(false)
  useEffect(() => {
    if (!menu) return
    const h = (e) => e.key === 'Escape' && setMenu(false)
    window.addEventListener('keydown', h)
    return () => window.removeEventListener('keydown', h)
  }, [menu])
  // קופה נעולה: Ctrl+Shift+Q → יציאה באישור מנהל
  useEffect(() => {
    if (!isKioskDevice) return
    const h = (e) => {
      if (e.ctrlKey && e.shiftKey && (e.code === 'KeyQ' || e.key === 'q' || e.key === 'Q' || e.key === '/')) {
        e.preventDefault()
        setExitAsk(true)
      }
    }
    window.addEventListener('keydown', h, true)
    return () => window.removeEventListener('keydown', h, true)
  }, [])
  useEffect(() => setKioskSeller(user?.name || ''), [user])

  useEffect(() => {
    ;(async () => {
      await initDb()
      if (!cloudConfigured) ensureDefaultManager()
      // גרסת הדגמה בלבד: טוען נתוני דוגמה אוטומטית
      if ((DEMO || import.meta.env.VITE_DEMO) && list('product').length === 0) seedDemo()
      await startSync()
      startKioskMode()
      setReady(true)
    })()
  }, [])

  // נעילה אוטומטית אחרי 10 דקות ללא פעילות
  useEffect(() => {
    if (!user) return
    let t
    const reset = () => {
      clearTimeout(t)
      t = setTimeout(() => setUser(null), (user.self ? 2 : 10) * 60 * 1000)
    }
    reset()
    ;['pointerdown', 'keydown'].forEach((e) => window.addEventListener(e, reset))
    return () => {
      clearTimeout(t)
      ;['pointerdown', 'keydown'].forEach((e) => window.removeEventListener(e, reset))
    }
  }, [user])

  if (exitAsk) return <ManagerExit onCancel={() => setExitAsk(false)} />
  if (!ready) return <div className="splash">תתבוס…</div>

  // ענן מוגדר אבל המכשיר לא מחובר — חיבור חד-פעמי למכשיר
  if (cloudConfigured && sync.recovery) return <SetNewPassword />
  // כמה חנויות: חנות שממתינה / חסומה, או מנהל-על שלא נכנס לחנות
  if (cloudConfigured && sync.authed && sync.member === false && sync.store) {
    if (sync.store.is_super) return <SuperConsole sync={sync} />
    if (sync.store.status === 'pending' || sync.store.status === 'blocked') return <StoreWaiting store={sync.store} email={sync.email} />
  }
  if (cloudConfigured && (!sync.authed || sync.member === false)) return <CloudGate notMember={sync.authed && sync.member === false} email={sync.email} />
  if (cloudConfigured && sync.member === null) return <div className="splash">מתחבר…</div>
  if (cloudConfigured && !sync.pulledOnce && list('user').length === 0) return (
      <div className="splash">
        טוען נתונים מהשרת…
        {sync.error && (
          <div className="err small">
            {sync.error} <button className="btn small" onClick={syncNow}>נסה שוב</button>
          </div>
        )}
      </div>
    )

  if (!user) return <SellerLogin onLogin={(u) => (setUser(u), setTab('pos'))} acting={!!sync.store?.acting} />

  // רב / איש צוות — קנייה עצמית בלי מוכר: רק מסך קופה, עם הארנק שלו
  if (user.self) {
    const me = get('customer', user.customerId)
    if (!me || me.active === false || !me.selfLogin) {
      setTimeout(() => setUser(null), 0)
      return <div className="splash">יוצא…</div>
    }
    return (
      <div className="app">
        <header className="top">
          <div className="brand">
            <span className="logo">ת</span>
            <span>קנייה עצמית</span>
          </div>
          <div className="top-end">
            <SyncBadge s={sync} />
            <button className="user-chip" onClick={() => setUser(null)} title="יציאה">
              🙋 {me.name} · יציאה
            </button>
          </div>
        </header>
        <main>
          <Pos key={me.id} user={SELF_USER} self={{ customerId: me.id }} onDone={() => setTimeout(() => setUser(null), 1200)} />
        </main>
        <ToastHost />
        <ConfirmHost />
      </div>
    )
  }

  const fresh = get('user', user.id) || user
  const tabs = [
    ['pos', '🛒', 'קופה', true],
    ['customers', '👛', 'ארנקים', true],
    ['inventory', '📦', 'מלאי', fresh.role === 'manager'],
    ['orders', '🚚', 'הזמנות', fresh.role === 'manager'],
    ['suppliers', '💼', 'ספקים', fresh.role === 'manager'],
    ['yeshiva', '🏫', 'ישיבה', fresh.role === 'manager'],
    ['reports', '📊', 'דוחות', can(fresh, 'reports')],
    ['count', '💰', 'ספירה', true],
    ['settings', '⚙️', 'הגדרות', true],
    ['messages', '💬', 'הודעות', true],
  ].filter((t) => t[3])

  const go = (k) => {
    if (k === 'messages' && tab !== 'messages') setLastScreen(tabs.find((x) => x[0] === tab)?.[2] || 'אחר')
    setTab(k)
    setMenu(false)
  }
  const storeTitle = getSetting('general').title || sync.store?.name || ''
  const badge = (k) => (k === 'messages' ? unread.n : k === 'suppliers' ? overdue : 0)
  const cur = tabs.find((x) => x[0] === tab)

  return (
    <div className="app">
      <header className="top">
        <button className="menu-btn" onClick={() => setMenu(true)} title="תפריט" aria-label="תפריט">
          ☰
          {tabs.some(([k]) => k !== 'messages' && badge(k) > 0) && <span className="dot" />}
        </button>
        <div className="brand">
          <span className="logo">ת</span>
          <span className="brand-name">תתבוס</span>
          {storeTitle && (
            <span className="store-name" title="שם החנות — משנים בהגדרות ← פרטי המזנון">
              {storeTitle}
            </span>
          )}
        </div>
        <nav className="top-nav">
          <button className={tab === 'pos' ? 'on' : ''} onClick={() => go('pos')}>
            <span className="nav-i">🛒</span>
            <span className="nav-l">קופה</span>
          </button>
          <button className={'msg-btn' + (tab === 'messages' ? ' on' : '') + (unread.n ? ' has' : '')} onClick={() => go('messages')}>
            <span className="nav-i">💬</span>
            <span className="nav-l">הודעות</span>
            {unread.n > 0 && <span className="nav-badge">{unread.n}</span>}
          </button>
          {cur && cur[0] !== 'pos' && cur[0] !== 'messages' && (
            <span className="cur-tab">
              {cur[1]} {cur[2]}
            </span>
          )}
        </nav>
        <div className="top-end">
          <SyncBadge s={sync} />
          <button className="user-chip" onClick={() => setUser(null)} title={'מחובר: ' + fresh.name + ' — לחיצה להחלפת מוכר / נעילה'}>
            👤 <span className="uc-name">{fresh.name}</span> 🔒
          </button>
        </div>
      </header>
      {menu && (
        <div className="side-bg" onMouseDown={(e) => e.target === e.currentTarget && setMenu(false)}>
          <aside className="side">
            <div className="side-head">
              <span className="logo">ת</span>
              <div className="grow">
                <b>תתבוס</b>
                {storeTitle && <div className="small">{storeTitle}</div>}
              </div>
              <button className="icon-btn" onClick={() => setMenu(false)} aria-label="סגור">
                ✕
              </button>
            </div>
            <div className="side-list">
              {tabs.map(([k, i, l]) => (
                <button key={k} className={tab === k ? 'on' : ''} onClick={() => go(k)}>
                  <span className="nav-i">{i}</span>
                  <span className="grow">{l}</span>
                  {badge(k) > 0 && <span className="nav-badge static">{k === 'suppliers' ? '⚠' + badge(k) : badge(k)}</span>}
                </button>
              ))}
            </div>
            <div className="side-foot">
              <SyncBadge s={sync} />
              <button className="btn small" onClick={() => (setMenu(false), setUser(null))}>
                👤 {fresh.name} — החלף / נעל 🔒
              </button>
            </div>
          </aside>
        </div>
      )}
      {kiosk.alerts.length > 0 && <KioskAlertBar alerts={kiosk.alerts} onOpen={() => setTab('settings')} />}
      {sync.store?.acting && (
        <div className="acting-bar">
          <span className="acting-t">
            🛠 מנהל מערכת בתוך: <b>{sync.store.name}</b>
          </span>
          <button className="btn small" onClick={() => enterStore(null)}>
            יציאה
          </button>
        </div>
      )}
      <main>
        {tab === 'pos' && <Pos user={fresh} />}
        {tab === 'customers' && <Customers user={fresh} />}
        {tab === 'inventory' && <Inventory user={fresh} />}
        {tab === 'orders' && <Orders user={fresh} />}
        {tab === 'messages' && <Messages user={fresh} lastScreen={lastScreen} />}
        {tab === 'suppliers' && <Suppliers user={fresh} onOpenYeshiva={() => setTab('yeshiva')} />}
        {tab === 'yeshiva' && <Yeshiva user={fresh} />}
        {tab === 'reports' && <Reports user={fresh} />}
        {tab === 'count' && <CashCount user={fresh} />}
        {tab === 'settings' && <Settings user={fresh} sync={sync} />}
      </main>
      <ToastHost />
      <ConfirmHost />
      <SimilarHost />
    </div>
  )
}

function SyncBadge({ s }) {
  if (DEMO) return <span className="sync local" title="מצב הדגמה — לא מחובר לשרת">● הדגמה</span>
  if (s.mode === 'local') return <span className="sync local" title="עובד מקומית בלבד — לא מוגדר שרת">● מקומי</span>
  if (!s.online) return <span className="sync off" title="אין אינטרנט — הכל נשמר ויסונכרן אחר כך">● לא מקוון{s.pending ? ` (${s.pending})` : ''}</span>
  if (s.error) return <button className="sync err" title={s.error} onClick={syncNow}>● שגיאת סנכרון</button>
  if (s.syncing || s.pending) return <span className="sync busy">● מסנכרן{s.pending ? ` (${s.pending})` : ''}</span>
  return <span className="sync ok" title={s.lastSync ? 'סונכרן ' + fmtTime(s.lastSync.toISOString()) : ''}>● מסונכרן</span>
}

// ---------- כניסת מוכר ----------
const SELF_USER = { id: 'self', name: 'קנייה עצמית', role: 'self', active: true, perms: {} }

function SellerLogin({ onLogin, acting }) {
  useVersion()
  const [selfMode, setSelfMode] = useState(false)
  const selfList = list('customer')
    .filter((c) => c.active !== false && c.selfLogin && c.pinHash)
    .sort((a, b) => a.name.localeCompare(b.name, 'he'))
  if (selfMode) return <SelfLogin people={selfList} onBack={() => setSelfMode(false)} onLogin={(c) => onLogin({ id: 'self:' + c.id, self: true, customerId: c.id, name: c.name, role: 'self', perms: {} })} />
  return <SellerLoginInner onLogin={onLogin} acting={acting} onSelf={selfList.length ? () => setSelfMode(true) : null} />
}

// ---------- כניסת רבנים וצוות (קנייה עצמית) ----------
function SelfLogin({ people, onLogin, onBack }) {
  const [sel, setSel] = useState(null)
  const [pin, setPin] = useState('')
  const [err, setErr] = useState('')
  const [q, setQ] = useState('')
  const tries = useState(() => ({ n: 0, until: 0 }))[0]
  function tryPin(p, final) {
    if (!sel) return
    if (Date.now() < tries.until) return setErr('יותר מדי ניסיונות. נסה שוב בעוד דקה')
    if (p.length >= 4 && hashPin(p) === sel.pinHash) {
      tries.n = 0
      setPin('')
      return onLogin(sel)
    }
    if (final || p.length >= 6) {
      tries.n++
      if (tries.n >= 5) tries.until = Date.now() + 60000
      setErr('קוד שגוי')
      setPin('')
    }
  }
  function press(d) {
    setErr('')
    const p = (pin + d).slice(0, 6)
    setPin(p)
    tryPin(p, false)
  }
  useEffect(() => {
    const h = (e) => {
      if (!sel) return
      if (/^\d$/.test(e.key)) press(e.key)
      else if (e.key === 'Backspace') setPin((p) => p.slice(0, -1))
      else if (e.key === 'Enter') {
        e.preventDefault()
        tryPin(pin, true)
      } else if (e.key === 'Escape') setSel(null)
    }
    window.addEventListener('keydown', h)
    return () => window.removeEventListener('keydown', h)
  })
  const shown = q.trim() ? people.filter((c) => c.name.includes(q.trim())) : people
  return (
    <div className="login">
      <div className="login-box">
        <div className="login-logo">🙋</div>
        <h1>רבנים וצוות</h1>
        <p className="muted">קנייה עצמית מהארנק האישי</p>
        {!sel ? (
          <>
            {people.length > 8 && <input placeholder="🔍 חיפוש שם" value={q} onChange={(e) => setQ(e.target.value)} autoFocus />}
            <div className="seller-list">
              {shown.map((c) => (
                <button key={c.id} className="seller" onClick={() => (setSel(c), setPin(''), setErr(''))}>
                  <span className="av">{c.name[0]}</span>
                  {c.name}
                </button>
              ))}
            </div>
            <button className="btn" style={{ marginTop: 12 }} onClick={onBack}>
              ← חזרה לכניסת מוכרים
            </button>
          </>
        ) : (
          <>
            <button className="seller sel" onClick={() => (setSel(null), setPin(''))}>
              <span className="av">{sel.name[0]}</span>
              {sel.name} <small>החלף</small>
            </button>
            <p className="muted small">הקש את הקוד האישי</p>
            <div className="pin-dots">
              {[0, 1, 2, 3].map((i) => (
                <span key={i} className={i < pin.length ? 'on' : ''} />
              ))}
              {pin.length > 4 && <span className="on" />}
              {pin.length > 5 && <span className="on" />}
            </div>
            {err && <div className="err">{err}</div>}
            <div className="pad">
              {['1', '2', '3', '4', '5', '6', '7', '8', '9', '⌫', '0', '✓'].map((k) => (
                <button key={k} onClick={() => (k === '⌫' ? setPin(pin.slice(0, -1)) : k === '✓' ? tryPin(pin, true) : press(k))}>
                  {k}
                </button>
              ))}
            </div>
          </>
        )}
      </div>
    </div>
  )
}

function SellerLoginInner({ onLogin, acting, onSelf }) {
  const users = list('user').filter((u) => u.active !== false)
  const [sel, setSel] = useState(users.length === 1 ? users[0] : null)
  const [pin, setPin] = useState('')
  const [err, setErr] = useState('')
  const onlyDefault = users.length === 1 && users[0].pinHash === hashPin('1234')
  const fp = useFingerprint()
  const [fpBusy, setFpBusy] = useState(false)
  const hasFp = users.some((u) => u.fpTemplates?.length)
  async function fingerLogin() {
    setErr('')
    setFpBusy(true)
    try {
      const r = await fpIdentify()
      const u = users.find((x) => x.id === r.userId)
      if (!u) throw new Error('האצבע לא מזוהה')
      if (sel && sel.id !== u.id) throw new Error(`האצבע שייכת ל${u.name}`)
      onLogin(u)
    } catch (e) {
      setErr(e.message || String(e))
    }
    setFpBusy(false)
  }

  function press(d) {
    setErr('')
    const p = (pin + d).slice(0, 8)
    setPin(p)
    if (sel && p.length >= 4 && hashPin(p) === sel.pinHash) {
      setPin('')
      onLogin(sel)
    }
  }
  function submit() {
    if (sel && hashPin(pin) === sel.pinHash) onLogin(sel)
    else {
      setErr('קוד שגוי')
      setPin('')
    }
  }
  useEffect(() => {
    const h = (e) => {
      if (!sel) return
      if (/^\d$/.test(e.key)) press(e.key)
      else if (e.key === 'Backspace') setPin((p) => p.slice(0, -1))
      else if (e.key === 'Enter') submit()
    }
    window.addEventListener('keydown', h)
    return () => window.removeEventListener('keydown', h)
  })

  return (
    <div className="login">
      <div className="login-box">
        <div className="login-logo">ת</div>
        <h1>תתבוס</h1>
        <p className="muted">{deviceName()}</p>
        {DEMO && (
          <div className="demo-note">
            🧪 <b>מצב הדגמה</b> — נתוני דוגמה בלבד, נשמרים רק במכשיר הזה.
            <br />
            מנהל: קוד <b>1234</b> · מוכר יוסי: קוד <b>1111</b>
          </div>
        )}
        {fp.ready && hasFp && (
          <button className="btn primary big" disabled={fpBusy} onClick={fingerLogin}>
            {fpBusy ? '👆 הנח אצבע על הקורא…' : '👆 כניסה באצבע'}
          </button>
        )}
        {!sel ? (
          <>
            {err && <div className="err">{err}</div>}
            <h3>מי מוכר עכשיו?</h3>
            <div className="seller-list">
              {users.map((u) => (
                <button key={u.id} className="seller" onClick={() => setSel(u)}>
                  <span className="av">{u.name[0]}</span>
                  {u.name}
                  {u.role === 'manager' && <small>מנהל</small>}
                </button>
              ))}
            </div>
            {onSelf && (
              <button className="btn big" style={{ marginTop: 12, width: '100%' }} onClick={onSelf}>
                🙋 רבנים וצוות — קנייה עצמית
              </button>
            )}
          </>
        ) : (
          <>
            <button className="seller sel" onClick={() => (setSel(null), setPin(''))}>
              <span className="av">{sel.name[0]}</span>
              {sel.name} <small>החלף</small>
            </button>
            <div className="pin-dots">
              {[0, 1, 2, 3].map((i) => (
                <span key={i} className={i < pin.length ? 'on' : ''} />
              ))}
              {pin.length > 4 && <span className="on" />}
            </div>
            {err && <div className="err">{err}</div>}
            <div className="pad">
              {['1', '2', '3', '4', '5', '6', '7', '8', '9', '⌫', '0', '✓'].map((k) => (
                <button key={k} onClick={() => (k === '⌫' ? setPin(pin.slice(0, -1)) : k === '✓' ? submit() : press(k))}>
                  {k}
                </button>
              ))}
            </div>
            {onlyDefault && !DEMO && <p className="muted small">קוד ראשוני: 1234 — שנה אותו בהגדרות</p>}
            {acting && (
              <button className="btn" style={{ marginTop: 10 }} onClick={() => onLogin(SUPER_USER)}>
                🛠 כניסה כמנהל מערכת
              </button>
            )}
          </>
        )}
      </div>
    </div>
  )
}

// ---------- כניסה למערכת (פעם אחת לכל מכשיר) ----------
function CloudGate({ notMember, email: currentEmail }) {
  const [mode, setMode] = useState(() => (localStorage.getItem('tt_email') ? 'login' : 'choose')) // choose | login | signup | forgot
  const [email, setEmail] = useState(() => localStorage.getItem('tt_email') || '')
  const [pw, setPw] = useState('')
  const [pw2, setPw2] = useState('')
  const [storeName, setStoreName] = useState('')
  const [phone, setPhone] = useState('')
  const [show, setShow] = useState(false)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [info, setInfo] = useState('')

  const go = (m) => {
    setMode(m)
    setErr('')
    setInfo('')
  }
  const remember = () => {
    try {
      localStorage.setItem('tt_email', email.trim())
    } catch {}
  }

  async function submit(e) {
    e.preventDefault()
    setErr('')
    setInfo('')
    const em = email.trim().toLowerCase()
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(em)) return setErr('כתובת מייל לא תקינה')
    if (!navigator.onLine) return setErr('צריך אינטרנט בכניסה הראשונה של המכשיר')
    setBusy(true)
    try {
      if (mode === 'login') {
        remember()
        await cloudLogin(em, pw)
      } else if (mode === 'signup') {
        if (pw.length < 6) throw new Error('סיסמה של 6 תווים לפחות')
        if (pw !== pw2) throw new Error('הסיסמאות לא זהות')
        remember()
        const r = await cloudSignup(em, pw, { store_name: storeName.trim(), phone: phone.trim() })
        if (r === 'exists') {
          setMode('login')
          setPw('')
          setPw2('')
          setInfo('המייל הזה כבר רשום — הכנס את הסיסמה שלו')
        } else if (r === 'confirm') {
          setMode('login')
          setInfo('נשלח מייל אישור. לחץ על הקישור במייל ואז התחבר כאן.')
        }
      } else if (mode === 'forgot') {
        await cloudResetPassword(em)
        setInfo('נשלח מייל עם קישור לבחירת סיסמה חדשה. פתח אותו במכשיר הזה.')
      }
    } catch (x) {
      setErr(x.message || String(x))
    }
    setBusy(false)
  }

  return (
    <div className="login">
      <form className="login-box" onSubmit={submit}>
        <div className="login-logo">ת</div>
        <h1>תתבוס</h1>
        {notMember && (
          <div className="err">
            המייל {currentEmail} לא שייך לאף חנות.
            <br />
            <button type="button" className="btn small" onClick={() => cloudLogout()}>
              התנתק
            </button>
          </div>
        )}

        {mode === 'choose' && (
          <>
            <p className="muted">כל המכשירים של החנות נכנסים עם אותו מייל וסיסמה. עושים את זה פעם אחת בכל מכשיר.</p>
            <button type="button" className="btn primary big" onClick={() => go('login')}>
              יש לי כבר חשבון — כניסה
            </button>
            <button type="button" className="btn big" onClick={() => go('signup')}>
              חנות חדשה — הרשמה
            </button>
          </>
        )}

        {mode !== 'choose' && (
          <>
            <h3>{mode === 'login' ? 'כניסה' : mode === 'signup' ? 'הרשמת חנות חדשה' : 'שכחתי סיסמה'}</h3>
            {mode === 'signup' && (
              <>
                <p className="muted small">אחרי ההרשמה החנות תיפתח לשימוש לאחר אישור. בכל מכשיר נוסף נכנסים עם אותו מייל וסיסמה.</p>
                <input placeholder="שם החנות / המזנון" value={storeName} onChange={(e) => setStoreName(e.target.value)} />
                <input placeholder="טלפון ליצירת קשר" value={phone} onChange={(e) => setPhone(e.target.value)} inputMode="tel" dir="ltr" />
                <p className="muted small">הוזמנת על ידי חנות קיימת? השאר את שם החנות ריק.</p>
              </>
            )}
            <input placeholder="מייל" value={email} onChange={(e) => setEmail(e.target.value)} type="email" autoComplete="username" dir="ltr" />
            {mode !== 'forgot' && (
              <div className="pw-wrap">
                <input
                  placeholder="סיסמה"
                  value={pw}
                  onChange={(e) => setPw(e.target.value)}
                  type={show ? 'text' : 'password'}
                  autoComplete={mode === 'signup' ? 'new-password' : 'current-password'}
                  dir="ltr"
                />
                <button type="button" className="icon-btn" onClick={() => setShow(!show)} title="הצג סיסמה">
                  {show ? '🙈' : '👁'}
                </button>
              </div>
            )}
            {mode === 'signup' && <input placeholder="סיסמה שוב" value={pw2} onChange={(e) => setPw2(e.target.value)} type={show ? 'text' : 'password'} autoComplete="new-password" dir="ltr" />}
            {err && <div className="err">{err}</div>}
            {info && <div className="info">{info}</div>}
            <button className="btn primary big" disabled={busy}>
              {busy ? 'רגע…' : mode === 'login' ? 'כניסה' : mode === 'signup' ? 'הרשמה וכניסה' : 'שלח לי קישור'}
            </button>
            <div className="row space small">
              {mode !== 'login' && (
                <button type="button" className="link" onClick={() => go('login')}>
                  יש לי חשבון — כניסה
                </button>
              )}
              {mode !== 'signup' && (
                <button type="button" className="link" onClick={() => go('signup')}>
                  חנות חדשה? הרשמה
                </button>
              )}
              {mode === 'login' && (
                <button type="button" className="link" onClick={() => go('forgot')}>
                  שכחתי סיסמה
                </button>
              )}
            </div>
          </>
        )}
      </form>
    </div>
  )
}

function SetNewPassword() {
  const [pw, setPw] = useState('')
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)
  return (
    <div className="login">
      <form
        className="login-box"
        onSubmit={async (e) => {
          e.preventDefault()
          if (pw.length < 6) return setErr('סיסמה של 6 תווים לפחות')
          setBusy(true)
          try {
            await cloudSetPassword(pw)
            toast('הסיסמה עודכנה')
          } catch (x) {
            setErr(x.message)
          }
          setBusy(false)
        }}
      >
        <div className="login-logo">ת</div>
        <h1>סיסמה חדשה</h1>
        <input placeholder="סיסמה חדשה" type="password" value={pw} onChange={(e) => setPw(e.target.value)} autoComplete="new-password" dir="ltr" />
        {err && <div className="err">{err}</div>}
        <button className="btn primary big" disabled={busy}>
          שמור
        </button>
      </form>
    </div>
  )
}

// ---------- הגדרות ----------
function Settings({ user, sync }) {
  useVersion()
  const isMgr = user.role === 'manager'
  const [edit, setEdit] = useState(null)
  const [dn, setDn] = useState(deviceName())
  const [adv, setAdv] = useState(false)
  const [url, setUrl] = useState(() => localStorage.getItem('tt_sb_url') || '')
  const [key, setKey] = useState(() => localStorage.getItem('tt_sb_key') || '')
  const [myPin, setMyPin] = useState('')
  const [sec, setSec] = useState('general')
  const users = list('user')
  const SECS = [
    ['general', '⚙️ כללי'],
    ['setup', '🧰 התקנה'],
    ['sellers', '👤 מוכרים'],
    ['registers', '🖥 קופות פעילות'],
    ['data', '💾 נתונים'],
  ]
  const show = (k) => (isMgr ? sec === k : k === 'general')

  function backup() {
    const out = {}
    for (const k of KINDS) out[k] = list(k, true)
    downloadFile(`tatbus-backup-${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify(out), 'application/json')
  }
  function restore(e) {
    const f = e.target.files?.[0]
    if (!f) return
    const r = new FileReader()
    r.onload = async () => {
      try {
        const d = JSON.parse(r.result)
        if (!(await confirmDlg('לשחזר מגיבוי? רשומות חדשות יותר לא יידרסו.', 'שחזר'))) return
        const rows = []
        for (const k of KINDS) for (const rec of d[k] || []) rows.push({ kind: k, id: rec.id, data: rec, deleted: !!rec.deleted })
        // שמירה מחדש של כל רשומה — כך היא גם נשלחת לשרת
        saveMany(rows.map((row) => [row.kind, { ...row.data }]))
        toast('שוחזר')
      } catch {
        toast('קובץ לא תקין', 'err')
      }
    }
    r.readAsText(f)
  }

  return (
    <div className="page">
      <div className="page-head">
        <h2>הגדרות</h2>
      </div>
      {isMgr && (
        <div className="seg wrap settings-tabs">
          {SECS.map(([k, l]) => (
            <button key={k} className={sec === k ? 'on' : ''} onClick={() => setSec(k)}>
              {l}
            </button>
          ))}
        </div>
      )}

      {show('general') && <div className="two-col">
        {isMgr && <GeneralSettings />}
        <div className="card">
          <h3>המכשיר הזה</h3>
          {sync.store?.name && (
            <p>
              מחובר לחנות: <b>{sync.store.name}</b>
            </p>
          )}
          <Field label="שם המכשיר (מופיע בדוחות ובספירת קופה)" hint={isMgr ? '' : 'רק מנהל יכול לשנות את שם המכשיר'}>
            {isMgr ? (
              <div className="row gap-s">
                <input value={dn} onChange={(e) => setDn(e.target.value)} />
                <button className="btn" onClick={() => (setDeviceName(dn.trim() || 'קופה'), toast('נשמר'))}>
                  שמור
                </button>
              </div>
            ) : (
              <input value={deviceName()} readOnly disabled />
            )}
          </Field>
          <Field label="שינוי הקוד האישי שלי">
            <div className="row gap-s">
              <input type="password" inputMode="numeric" placeholder="קוד חדש (4+ ספרות)" value={myPin} onChange={(e) => setMyPin(e.target.value.replace(/\D/g, ''))} />
              <button
                className="btn"
                onClick={() => {
                  if (myPin.length < 4) return toast('לפחות 4 ספרות', 'err')
                  if (list('user').some((u) => u.id !== user.id && u.pinHash === hashPin(myPin))) return toast('הקוד תפוס, בחר אחר', 'err')
                  save('user', { ...user, pinHash: hashPin(myPin) })
                  setMyPin('')
                  toast('הקוד עודכן')
                }}
              >
                עדכן
              </button>
            </div>
          </Field>
        </div>

        <div className="card">
          <h3>סנכרון</h3>
          {sync.mode === 'local' ? (
            <p>
              <b>מצב מקומי</b> — הנתונים נשמרים רק במכשיר הזה. כדי לעבוד עם כמה מכשירים, הגדר Supabase (ראה README).
            </p>
          ) : (
            <>
              <div className="sum-row">
                <span>מחובר כ</span>
                <b dir="ltr">{sync.email}</b>
              </div>
              <div className="sum-row">
                <span>חיבור</span>
                <b>{sync.online ? 'מקוון' : 'לא מקוון'}</b>
              </div>
              <div className="sum-row">
                <span>ממתינים לשליחה</span>
                <b>{sync.pending}</b>
              </div>
              <div className="sum-row">
                <span>סנכרון אחרון</span>
                <b>{sync.lastSync ? sync.lastSync.toLocaleTimeString('he-IL') : '—'}</b>
              </div>
              {sync.error && <div className="err small">{sync.error}</div>}
              <div className="row gap-s">
                <button className="btn primary grow" onClick={syncNow}>
                  🔄 סנכרן עכשיו
                </button>
                {isMgr && (
                  <button
                    className="btn"
                    onClick={async () => {
                      const p = prompt('סיסמה חדשה לחשבון המזנון (לפחות 6 תווים). שים לב — המכשירים האחרים יישארו מחוברים.')
                      if (!p) return
                      try {
                        await cloudSetPassword(p)
                        toast('הסיסמה עודכנה')
                      } catch (x) {
                        toast(x.message, 'err')
                      }
                    }}
                  >
                    החלף סיסמה
                  </button>
                )}
                {isMgr && (
                  <button
                    className="btn"
                    onClick={async () => {
                      if (sync.pending && !(await confirmDlg(`יש ${sync.pending} שינויים שעוד לא נשלחו! להתנתק בכל זאת?`, 'התנתק'))) return
                      cloudLogout()
                    }}
                  >
                    נתק מכשיר
                  </button>
                )}
              </div>
            </>
          )}
        </div>
      </div>}

      {show('setup') && (
        <>
          <NedarimSettings mode={sync.mode} />
          <KioskSettings part="install" />
          {cloudConfigured && <MembersSettings />}
          {sync.store?.is_super && <StoresAdmin />}
          <div className="card">
            <h3>🔌 חיבור לשרת (מתקדם)</h3>
            <p className="muted small">בדרך כלל לא צריך לגעת בזה. משמש רק להתקנה ידנית של שרת Supabase.</p>
            <Field label="Supabase URL">
              <input dir="ltr" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://xxxx.supabase.co" />
            </Field>
            <Field label="Supabase anon key">
              <input dir="ltr" value={key} onChange={(e) => setKey(e.target.value)} />
            </Field>
            <button className="btn" onClick={() => setCloudConfig(url.trim(), key.trim())}>
              שמור וטען מחדש
            </button>
          </div>
        </>
      )}

      {show('registers') && <KioskSettings part="status" />}

      {show('sellers') && (
        <div className="card">
          <div className="row space">
            <h3>מוכרים ומשתמשים</h3>
            <button className="btn primary" onClick={() => setEdit({ role: 'seller', active: true, staffDiscountPct: 0, perms: { void: true, topup: true, terminal: true, drawer: true, reports: false } })}>
              + מוכר
            </button>
          </div>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>שם</th>
                  <th>תפקיד</th>
                  <th>ביטול/מחיקה</th>
                  <th>טעינת ארנק</th>
                  <th>הנחת עובד</th>
                  <th>מסופון</th>
                  <th>דוחות</th>
                  <th>פעיל</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {users.map((u) => (
                  <tr key={u.id}>
                    <td>
                      <b>{u.name}</b>
                    </td>
                    <td>{u.role === 'manager' ? 'מנהל' : 'מוכר'}</td>
                    {['void', 'topup'].map((p) => (
                      <td key={p}>{can(u, p) ? '✓' : '—'}</td>
                    ))}
                    <td>{Number(u.staffDiscountPct) ? u.staffDiscountPct + '%' : '—'}</td>
                    {['terminal', 'reports'].map((p) => (
                      <td key={p}>{can(u, p) ? '✓' : '—'}</td>
                    ))}
                    <td>{u.active !== false ? '✓' : '—'}</td>
                    <td>
                      <button className="btn small" onClick={() => setEdit(u)}>
                        ✎
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {show('data') && <DataReset storeName={sync.store?.name} />}

      {show('data') && (
        <div className="card">
          <h3>נתונים</h3>
          <div className="row gap-s wrap">
            <button className="btn" onClick={backup}>
              ⬇ גיבוי לקובץ
            </button>
            <label className="btn">
              ⬆ שחזור מגיבוי
              <input type="file" accept=".json" hidden onChange={restore} />
            </label>
            {list('product').length === 0 && (
              <button
                className="btn"
                onClick={() => {
                  seedDemo()
                  toast('נטענו נתוני דוגמה')
                }}
              >
                🧪 טען נתוני דוגמה
              </button>
            )}
            {sync.mode === 'local' && (
              <button
                className="btn danger"
                onClick={async () => {
                  if (!(await confirmDlg('למחוק את כל הנתונים במכשיר הזה? אין דרך חזרה!', 'מחק הכל'))) return
                  wipeLocal()
                  ensureDefaultManager()
                  location.reload()
                }}
              >
                מחק את כל הנתונים
              </button>
            )}
          </div>
        </div>
      )}

      <p className="muted center small">תתבוס · גרסה 0.1</p>
      {edit && <UserEditor u={edit} me={user} onClose={() => setEdit(null)} />}
    </div>
  )
}

function UserEditor({ u, me, onClose }) {
  const [f, setF] = useState({ ...u, perms: { ...(u.perms || {}) } })
  const [pin, setPin] = useState('')
  const fp = useFingerprint()
  const [enrolling, setEnrolling] = useState(false)
  async function enroll() {
    setEnrolling(true)
    try {
      const t = await fpEnroll(u.id)
      const other = list('user').find((x) => x.id !== u.id && (x.fpTemplates || []).includes(t))
      if (other) throw new Error(`האצבע הזאת כבר משויכת ל${other.name}`)
      if ((f.fpTemplates || []).includes(t)) {
        toast('האצבע הזאת כבר רשומה אצלו')
      } else {
        // Windows Hello: עד 10 אצבעות (מפתחות קטנים). קורא עם SDK: עד 3 תבניות.
        const max = fp.mode === 'winhello' ? 10 : 3
        setF((x) => ({ ...x, fpTemplates: [...(x.fpTemplates || []), t].slice(-max) }))
        toast('✓ האצבע נרשמה — לחץ שמור')
      }
    } catch (e) {
      toast(e.message || String(e), 'err')
    }
    setEnrolling(false)
  }
  const setPerm = (k) => (v) => setF({ ...f, perms: { ...f.perms, [k]: v } })
  function ok() {
    if (!f.name?.trim()) return toast('חסר שם', 'err')
    if (!u.id && pin.length < 4) return toast('קוד של 4 ספרות לפחות', 'err')
    if (pin && pin.length < 4) return toast('קוד של 4 ספרות לפחות', 'err')
    if (pin && list('user').some((x) => x.id !== u.id && x.pinHash === hashPin(pin))) return toast('הקוד תפוס, בחר אחר', 'err')
    if (u.id === me.id && f.role !== 'manager') return toast('אי אפשר להוריד לעצמך הרשאת מנהל', 'err')
    if (u.role === 'manager' && (f.role !== 'manager' || f.active === false) && list('user').filter((x) => x.role === 'manager' && x.active !== false).length <= 1)
      return toast('חייב להישאר לפחות מנהל אחד', 'err')
    save('user', { ...f, name: f.name.trim(), staffDiscountPct: Math.max(0, Math.min(100, Number(f.staffDiscountPct) || 0)), ...(pin ? { pinHash: hashPin(pin) } : {}) })
    toast('נשמר')
    onClose()
  }
  async function del() {
    if (u.id === me.id) return toast('אי אפשר למחוק את עצמך', 'err')
    if (u.role === 'manager' && list('user').filter((x) => x.role === 'manager' && x.active !== false && x.id !== u.id).length < 1)
      return toast('חייב להישאר לפחות מנהל אחד', 'err')
    if (!(await confirmDlg(`למחוק את ${u.name}?\nהמכירות שלו נשארות בדוחות עם השם שלו.\nאם רק צריך לחסום כניסה — עדיף לכבות "פעיל".`, '🗑 מחק'))) return
    remove('user', u.id)
    toast('נמחק')
    onClose()
  }
  return (
    <Modal title={u.id ? 'עריכת משתמש' : 'מוכר חדש'} onClose={onClose} small>
      <Field label="שם">
        <input value={f.name || ''} onChange={(e) => setF({ ...f, name: e.target.value })} autoFocus />
      </Field>
      <Field label={u.id ? 'קוד חדש (ריק = ללא שינוי)' : 'קוד כניסה (4+ ספרות)'}>
        <input type="password" inputMode="numeric" value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))} />
      </Field>
      <Field label="אחוז הנחת עובד (כשהוא קונה לעצמו)" hint="מוצר עם 'מחיר מוכרים' קבוע — יקבל את המחיר הזה במקום האחוז">
        <input type="number" inputMode="numeric" min="0" max="100" value={f.staffDiscountPct ?? ''} onChange={(e) => setF({ ...f, staffDiscountPct: e.target.value })} placeholder="0" />
      </Field>
      <div className="seg">
        {[
          ['seller', 'מוכר'],
          ['manager', 'מנהל'],
        ].map(([k, l]) => (
          <button key={k} className={f.role === k ? 'on' : ''} onClick={() => setF({ ...f, role: k })}>
            {l}
          </button>
        ))}
      </div>
      {f.role === 'seller' && (
        <>
          <Toggle checked={f.perms.void} onChange={setPerm('void')} label="מותר לבטל עסקה מלאה" />
          <Toggle checked={!!f.perms.partial} onChange={setPerm('partial')} label="מותר לבטל חלק מעסקה (עריכה)" />
          <Toggle checked={f.perms.returns !== false} onChange={setPerm('returns')} label="מותר לבצע החזרות" />
          <Toggle checked={f.perms.exchange !== false} onChange={setPerm('exchange')} label="מותר לבצע החלפות" />
          <p className="muted small">בלי הרשאה — הפעולה אפשרית רק עם קוד מנהל.</p>
          <Toggle checked={f.perms.topup} onChange={setPerm('topup')} label="מותר לטעון ארנקים" />
          <Toggle checked={!!f.perms.customers} onChange={setPerm('customers')} label="מותר להוסיף / לערוך ארנקים (בחורים)" />
          <Toggle checked={f.perms.terminal !== false} onChange={setPerm('terminal')} label="מותר לרשום אשראי במסופון" />
          <Toggle checked={f.perms.drawer !== false} onChange={setPerm('drawer')} label="מותר לפתוח מגירה בלי מכירה (נרשם בדוחות)" />
          <Toggle checked={f.perms.reports} onChange={setPerm('reports')} label="רואה דוחות" />
        </>
      )}
      <Toggle checked={f.active !== false} onChange={(v) => setF({ ...f, active: v })} label="פעיל" />
      <div className="fp-box">
        <b>👆 טביעת אצבע</b>{' '}
        <span className="muted small">{f.fpTemplates?.length ? `${f.fpTemplates.length} אצבעות רשומות` : 'לא רשום'}</span>
        {fp.ready ? (
          <div className="row gap-s">
            <button className="btn small primary" disabled={enrolling} onClick={enroll}>
              {enrolling ? (fp.mode === 'winhello' ? 'הנח את האצבע על הקורא…' : 'הנח את האצבע 3 פעמים…') : fp.mode === 'winhello' ? '+ קשר אצבע' : '+ רשום אצבע'}
            </button>
            {f.fpTemplates?.length > 0 && (
              <button className="btn small" onClick={() => setF({ ...f, fpTemplates: [] })}>
                מחק טביעות
              </button>
            )}
          </div>
        ) : (
          <div className="muted small">קורא טביעות לא מחובר למחשב הזה</div>
        )}
        {fp.ready && fp.mode === 'winhello' && (
          <div className="muted small">
            קודם מוסיפים את האצבע של המוכר ב-Windows (הגדרות ← חשבונות ← אפשרויות כניסה ← טביעת אצבע ← "הוסף אצבע נוספת"), ורק אז "קשר אצבע" כאן.
          </div>
        )}
      </div>
      <button className="btn primary big grow" onClick={ok}>
        שמור
      </button>
      {u.id && u.id !== me.id && (
        <button className="btn danger grow" style={{ marginTop: 8 }} onClick={del}>
          🗑 מחק משתמש
        </button>
      )}
    </Modal>
  )
}

function NedarimSettings({ mode }) {
  const cur = getSetting('nedarim')
  const [f, setF] = useState({ enabled: true, parentLinks: true, minTopup: 50, title: 'מזנון הישיבה', ...cur })
  const set = (k) => (e) => setF({ ...f, [k]: e?.target ? e.target.value : e })
  function saveIt() {
    const mosad = String(f.mosad || '').replace(/\D/g, '')
    if (mosad && mosad.length !== 7) return toast('מספר מוסד צריך להיות 7 ספרות', 'err')
    if (f.apiValid && /^npk_/i.test(f.apiValid)) return toast('זה המפתח הסודי (ApiPassword)! צריך את "טקסט האימות" ApiValid', 'err')
    if (f.testMode && !getSetting('general').email) return toast('במצב בדיקה נדרים מחייבים מייל — מלא מייל ב"פרטי המזנון" ושמור', 'err')
    const surchargePct = Math.max(0, Math.min(20, Number(f.surchargePct) || 0))
    setSetting('nedarim', { ...f, mosad, apiValid: String(f.apiValid || '').trim(), minTopup: Number(f.minTopup) || 0, surchargePct, groupeSale: String(f.groupeSale || '').trim(), groupeTopup: String(f.groupeTopup || '').trim() })
    toast('נשמר')
  }
  return (
    <div className="card">
      <h3>💳 תשלום באשראי — נדרים פלוס</h3>
      {mode === 'local' || DEMO ? (
        <p className="muted">זמין רק כשהמערכת מחוברת לשרת.</p>
      ) : (
        <>
          <p className="muted small">
            בנדרים פלוס: עוד ← מפתחות API. מעתיקים את <b>מספר המוסד</b> ואת <b>טקסט האימות (ApiValid)</b>.{' '}
            <b>לא</b> את מפתח ה-ApiPassword (npk_…).
          </p>
          <div className="form-grid">
            <Field label="מספר מוסד">
              <input dir="ltr" inputMode="numeric" value={f.mosad || ''} onChange={set('mosad')} />
            </Field>
            <Field label="טקסט אימות (ApiValid)">
              <input dir="ltr" value={f.apiValid || ''} onChange={set('apiValid')} />
            </Field>
            <Field label="סכום מינימלי לטעינה בקישור ₪">
              <input type="number" value={f.minTopup} onChange={set('minTopup')} />
            </Field>
            <Field label="שם שיופיע בדף ההורים">
              <input value={f.title || ''} onChange={set('title')} />
            </Field>
            <Field label="קטגוריה בנדרים — מכירות בקופה" hint="בדיוק כמו שם הקטגוריה שפתחת בנדרים. ריק = השם שלמעלה">
              <input value={f.groupeSale || ''} onChange={set('groupeSale')} placeholder="למשל: מכירת מוצרי חנוכה" />
            </Field>
            <Field label="קטגוריה בנדרים — טעינת ארנק" hint="ריק = השם שלמעלה">
              <input value={f.groupeTopup || ''} onChange={set('groupeTopup')} />
            </Field>
            <Field label="תוספת על קנייה באשראי %" hint="אחוז מסך הקנייה. 0 = בלי תוספת">
              <input type="number" inputMode="decimal" min="0" max="20" step="0.1" value={f.surchargePct ?? ''} onChange={set('surchargePct')} placeholder="0" />
            </Field>
          </div>
          {Number(f.surchargePct) > 0 && <Toggle checked={!!f.surchargeTerminal} onChange={set('surchargeTerminal')} label="להוסיף את התוספת גם בתשלום במסופון" />}
          <Toggle checked={!!f.testMode} onChange={set('testMode')} label="🧪 מצב בדיקה (מוסד הבדיקות של נדרים — לא מחייב באמת)" />
          {f.testMode && (
            <p className="test-note small">
              במצב בדיקה עובדים רק כרטיסי טסט, למשל <span dir="ltr">4557430402321333</span>, תוקף <span dir="ltr">05/31</span>, CVV <span dir="ltr">098</span>.
              הטעינות והמכירות כן נרשמות בתתבוס — אחרי הבדיקה בטל אותן. לכבות לפני עבודה אמיתית!
            </p>
          )}
          <Toggle checked={f.enabled !== false} onChange={set('enabled')} label="אשראי פעיל בקופה" />
          <Toggle checked={f.parentLinks !== false} onChange={set('parentLinks')} label="אפשר קישורי טעינה להורים" />
          <details>
            <summary className="muted small">כתובת לאישורי תשלום (לידיעה)</summary>
            <code className="small" dir="ltr" style={{ wordBreak: 'break-all' }}>
              {nedarimFnUrl}?cb=1
            </code>
            <p className="muted small">הכתובת נשלחת אוטומטית עם כל עסקה — אין צורך להגדיר אותה בנדרים. מומלץ להפעיל בנדרים "חתימת HMAC" ולשמור את המפתח בסוד NEDARIM_WEBHOOK_SECRET ב-Supabase.</p>
          </details>
          <button className="btn primary" onClick={saveIt}>
            שמור
          </button>
        </>
      )}
    </div>
  )
}

function GeneralSettings() {
  const cur = getSetting('general')
  const [f, setF] = useState({ title: 'מזנון הישיבה', ...cur })
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value })
  return (
    <div className="card">
      <h3>🏪 פרטי המזנון</h3>
      <p className="muted small">השם מופיע בראש המסך, במחירון ובהזמנות לספקים (וואטסאפ / מייל).</p>
      <div className="form-grid">
        <Field label="שם המזנון">
          <input value={f.title || ''} onChange={set('title')} />
        </Field>
        <Field label="איש קשר להזמנות">
          <input value={f.contactName || ''} onChange={set('contactName')} />
        </Field>
        <Field label="טלפון">
          <input value={f.phone || ''} onChange={set('phone')} inputMode="tel" dir="ltr" />
        </Field>
        <Field label="כתובת למשלוח">
          <input value={f.address || ''} onChange={set('address')} />
        </Field>
        <Field label="מייל (התראות על תקלות תשלום)">
          <input value={f.email || ''} onChange={set('email')} type="email" dir="ltr" />
        </Field>
      </div>
      <button
        className="btn primary"
        onClick={() => {
          const title = (f.title || '').trim() || 'מזנון'
          setSetting('general', { ...f, title })
          // אותו שם גם ברשימת החנויות בשרת (מה שמופיע בכותרת ובכניסה)
          if (sb && navigator.onLine)
            sb.rpc('tt_set_store_name', { p_name: title }).then(({ error }) => (error ? console.warn(error) : checkMember()))
          toast('נשמר')
        }}
      >
        שמור
      </button>
    </div>
  )
}

function KioskAlertBar({ alerts, onOpen }) {
  const markSeen = () => {
    const s = getSetting('kiosk')
    const mute = { ...(s.mute || {}) }
    // קופה שלא פעילה — משתיקים את ההפסקה הזו בלבד
    for (const a of alerts) if (a.level === 'high' && a.deviceId) mute[a.deviceId] = get('device', a.deviceId)?.lastSeen || ''
    setSetting('kiosk', { seenAt: new Date().toISOString(), mute })
  }
  return (
    <div className={'kiosk-alert ' + (alerts.some((a) => a.level === 'high') ? 'high' : '')}>
      <div className="grow">
        {alerts.map((a) => (
          <div key={a.key}>{a.text}</div>
        ))}
      </div>
      <button className="btn small" onClick={onOpen}>
        פרטים
      </button>
      <button className="btn small" onClick={markSeen}>
        ✓ ראיתי
      </button>
    </div>
  )
}

function KioskSettings({ part = 'all' }) {
  useVersion()
  const s = getSetting('kiosk')
  const [from, setFrom] = useState(s.from || '07:00')
  const [to, setTo] = useState(s.to || '23:30')
  const [perm, setPerm] = useState(typeof Notification === 'undefined' ? 'unsupported' : Notification.permission)
  const st = kioskStatus()
  const events = list('kevent')
    .filter((e) => e.type !== 'drawer')
    .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))
    .slice(0, 15)
  const ago = (iso) => {
    const m = Math.round((Date.now() - new Date(iso).getTime()) / 60000)
    return m < 1 ? 'עכשיו' : m < 60 ? `לפני ${m} דק׳` : new Date(iso).toLocaleString('he-IL', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })
  }
  return (
    <div className="card">
      <h3>{part === 'install' ? '🖥 התקנת קופה, מסך לקוח וחומרה' : '🖥 קופות פעילות — מצב והתראות'}</h3>
      {part !== 'install' && <p className="muted small">
        מחשב שנפתח מקובץ ההפעלה של הקופה מדווח כל דקה. יציאה מורשית: <b>Ctrl+Shift+Q</b> בקופה + קוד מנהל. אם הוא נסגר או מפסיק לדווח יותר מ-{STALE_MIN} דקות — תקפוץ כאן התראה למנהל (בכל מכשיר שבו מנהל מחובר).
      </p>}
      {part !== 'status' && (<>
      <div className="kiosk-install">
        <b>🧍 מסך לקוח</b>
        <p className="small">
          במחשב קופה עם מסך שני (מסך קטן שפונה לקונה) — קבצי הקופה הנעולה פותחים עליו אוטומטית את מסך הלקוח: המוצרים שנסרקו, הסכום לתשלום והיתרה בארנק.
          במחשב אחר אפשר לפתוח אותו ידנית ולגרור למסך השני:
        </p>
        <button className="btn" onClick={() => window.open(location.origin + '/?display=1&reg=' + regId(), 'tatbus-display', 'popup,width=800,height=480')}>
          פתח מסך לקוח בחלון
        </button>
      </div>
      <VfdSettings />
      <DrawerSettings />
      <div className="kiosk-install">
        <b>🖥 התקנת קופה נעולה במחשב Windows</b>
        <ol className="small">
          <li>במחשב הקופה יוצרים משתמש Windows רגיל (לא מנהל), למשל "Kupa", ונכנסים אליו. מוודאים ש-Google Chrome מותקן.</li>
          <li>מורידים את קבצי ההתקנה (כפתור למטה), מחלצים את כל הקבצים לתיקייה אחת.</li>
          <li>לוחצים פעמיים על <b>install-kiosk.bat</b> — הקופה נפתחת במסך מלא, ומעכשיו נפתחת לבד בכל כניסה.</li>
          <li>נכנסים פעם אחת עם המייל והסיסמה של המזנון.</li>
          <li>
            <b>נעילת Windows:</b> כשמחוברים כמשתמש הקופה לוחצים על <b>lock-kiosk.bat</b>. Windows יבקש שם וסיסמה של מנהל המחשב — מקלידים אותם. בוחרים מהרשימה את מספר משתמש הקופה (משתמש מנהל לא יינעל אף פעם) ומקלידים YES. אחרי שמופיע LOCKED מתנתקים ונכנסים שוב. מעכשיו משתמש הקופה רואה רק את הקופה — בלי שולחן עבודה ובלי שורת משימות, וגם אם סוגרים אותה היא חוזרת תוך שניות. יציאת מנהל (Ctrl+Shift+Q) מנתקת את המשתמש. זה חוסם את מקש Windows, מנהל המשימות, ההגדרות וכל תוכנה אחרת — רק אצל משתמש הקופה.
            את <b>unlock-kiosk.bat</b> וגם <b>kiosk-lock.ps1</b> מעתיקים לדיסק-און-קי (שניהם באותה תיקייה), ואת unlock-kiosk.bat מוחקים מהמחשב.
          </li>
        </ol>
        <div className="row gap-s wrap">
          <button className="btn primary" onClick={downloadKioskZip}>
            ⬇ הורד קבצי התקנה לקופה
          </button>
          <span className="muted small">
            יציאה: <b>Ctrl+Shift+Q</b> + קוד מנהל · חזרה: אייקון <b>Tatbus</b> בשולחן העבודה · ביטול נעילה: unlock-kiosk.bat מהדיסק-און-קי + סיסמת מנהל
          </span>
        </div>
      </div>
      <div className="kiosk-install">
        <b>👆 קורא טביעות אצבע (Windows Hello, למשל Homefish USB)</b>
        <ol className="small">
          <li>מחברים את הקורא למחשב הקופה.</li>
          <li>נכנסים ל-Windows כמשתמש הקופה (לפני הנעילה, או אחרי unlock-kiosk). הגדרות ← חשבונות ← אפשרויות כניסה ← טביעת אצבע: מגדירים PIN אם מבקשים, ומוסיפים אצבע לכל מוכר ("הוסף אצבע נוספת"). עד 10 אצבעות למשתמש Windows — יותר מוכרים? יוצרים משתמש Windows נוסף ומוסיפים שם.</li>
          <li>מורידים את הקבצים (כפתור למטה), מחלצים לתיקייה אחת ולוחצים פעמיים על <b>install-fp-bridge.bat</b> עם סיסמת מנהל המחשב. צריך להופיע OK.</li>
          <li>כאן בהגדרות ← משתמשים ← עריכת מוכר ← <b>+ קשר אצבע</b>, המוכר מניח את האצבע פעם אחת ← שמור.</li>
        </ol>
        <div className="row gap-s wrap">
          <button className="btn" onClick={downloadFpBridgeZip}>
            ⬇ הורד את תוכנת הקורא
          </button>
          <span className="muted small">שום טביעה לא יוצאת מהמחשב — תתבוס שומר רק איזה משתמש Windows ואיזו אצבע זוהו.</span>
        </div>
      </div>
      <div className="row gap-s wrap">
        <span>המחשב הזה: {isKioskDevice ? <b>🔒 קופה נעולה</b> : 'מחשב רגיל'}</span>
        <button className="btn small" onClick={() => setKioskDevice(!isKioskDevice)}>
          {isKioskDevice ? 'הפוך למחשב רגיל' : 'סמן כקופה נעולה'}
        </button>
      </div>
      </>)}
      {part !== 'install' && (<>
      {st.devices.length > 0 ? (
        <table>
          <tbody>
            {st.devices.map((d) => (
              <tr key={d.id}>
                <td>
                  <b>{d.name}</b>
                </td>
                <td className={d.down ? 'neg' : 'pos-bal'}>{d.down ? '🔴 לא פעילה' : '🟢 פעילה'}</td>
                <td className="small muted">דיווח אחרון: {ago(d.lastSeen)}</td>
                <td className="small">{d.seller ? 'מוכר: ' + d.seller : ''}</td>
                <td>
                  <button className="btn small" onClick={() => save('device', { ...d, retired: true })} title="הסר מהרשימה (מחשב שכבר לא משמש כקופה)">
                    הסר
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p className="muted small">אין עדיין קופות נעולות. אחרי הפעלה מקובץ הקופה החדש (עם ‎?kiosk=1) — המחשב יופיע כאן.</p>
      )}
      <Toggle checked={s.alerts !== false} onChange={(v) => setSetting('kiosk', { alerts: v })} label="להציג התראות" />
      <div className="row gap-s wrap">
        <span className="muted small">שעות התראה (מחוץ להן — שקט, למשל בלילה):</span>
        <input type="time" value={from} onChange={(e) => setFrom(e.target.value)} style={{ width: 120 }} />
        <span>עד</span>
        <input type="time" value={to} onChange={(e) => setTo(e.target.value)} style={{ width: 120 }} />
        <button className="btn small" onClick={() => (setSetting('kiosk', { from, to }), toast('נשמר'))}>
          שמור
        </button>
      </div>
      {perm !== 'unsupported' && (
        <div className="row gap-s wrap">
          <span className="muted small">התראה קופצת גם כשהחלון ברקע: {perm === 'granted' ? '✓ פעיל במכשיר הזה' : 'כבוי'}</span>
          {perm !== 'granted' && (
            <button className="btn small primary" onClick={async () => setPerm(await askNotifyPermission())}>
              🔔 הפעל התראות במכשיר הזה
            </button>
          )}
        </div>
      )}
      {events.length > 0 && (
        <details>
          <summary className="muted small">יומן פתיחה / סגירה</summary>
          {events.map((e) => (
            <div key={e.id} className="row space small">
              <span>{new Date(e.createdAt).toLocaleString('he-IL', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}</span>
              <span>{e.deviceName}</span>
              <span className={e.type === 'closed' ? 'neg' : e.type === 'exit_manager' ? 'warn' : 'pos-bal'}>
                {e.type === 'closed' ? 'נסגרה' : e.type === 'exit_manager' ? '🔓 יציאה באישור מנהל' : 'נפתחה'}
              </span>
              <span className="muted">{e.seller}</span>
            </div>
          ))}
        </details>
      )}
      </>)}
    </div>
  )
}

function ManagerExit({ onCancel }) {
  const managers = list('user').filter((u) => u.role === 'manager' && u.active !== false)
  const [sel, setSel] = useState(managers.length === 1 ? managers[0] : null)
  const [pin, setPin] = useState('')
  const [err, setErr] = useState('')
  const [done, setDone] = useState(false)
  async function tryPin(p) {
    if (sel && p.length >= 4 && hashPin(p) === sel.pinHash) {
      setDone(true)
      await managerExit(sel)
    }
  }
  function press(d) {
    setErr('')
    const p = (pin + d).slice(0, 8)
    setPin(p)
    tryPin(p)
  }
  useEffect(() => {
    const h = (e) => {
      if (e.key === 'Escape') onCancel()
      else if (/^\d$/.test(e.key)) press(e.key)
      else if (e.key === 'Backspace') setPin((p) => p.slice(0, -1))
      else if (e.key === 'Enter' && sel && hashPin(pin) !== sel.pinHash) (setErr('קוד שגוי'), setPin(''))
    }
    window.addEventListener('keydown', h)
    return () => window.removeEventListener('keydown', h)
  })
  return (
    <div className="login">
      <div className="login-box">
        <div className="login-logo">🔓</div>
        <h1>יציאה מהקופה</h1>
        {done ? (
          <p>
            <b>יוצא…</b>
            <br />
            <span className="muted small">אם החלון לא נסגר תוך כמה שניות — לחץ Alt+F4</span>
          </p>
        ) : (
          <>
            <p className="muted">רק מנהל יכול לצאת ממצב קופה נעולה</p>
            {!sel ? (
              <div className="seller-list">
                {managers.map((u) => (
                  <button key={u.id} className="seller" onClick={() => setSel(u)}>
                    <span className="av">{u.name[0]}</span>
                    {u.name}
                  </button>
                ))}
              </div>
            ) : (
              <>
                <b>{sel.name} — הקש קוד מנהל</b>
                <div className="pin-dots">
                  {[0, 1, 2, 3].map((i) => (
                    <span key={i} className={i < pin.length ? 'on' : ''} />
                  ))}
                </div>
                {err && <div className="err">{err}</div>}
                <div className="pad">
                  {['1', '2', '3', '4', '5', '6', '7', '8', '9', '⌫', '0', '✓'].map((k) => (
                    <button
                      key={k}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => (k === '⌫' ? setPin(pin.slice(0, -1)) : k === '✓' ? (hashPin(pin) === sel.pinHash ? tryPin(pin) : (setErr('קוד שגוי'), setPin(''))) : press(k))}
                    >
                      {k}
                    </button>
                  ))}
                </div>
              </>
            )}
            <button className="btn" onClick={onCancel}>
              ביטול — חזרה לקופה
            </button>
          </>
        )}
      </div>
    </div>
  )
}

// צג לקוח קטן (2 שורות) — ההגדרה נשמרת במחשב הזה בלבד
function VfdSettings() {
  const [c, setC] = useState(vfdCfg())
  const upd = (x) => {
    setVfdCfg(x)
    setC(vfdCfg())
  }
  return (
    <div className="kiosk-install">
      <b>🔢 צג לקוח קטן (2 שורות, "מספרים רצים")</b>
      <p className="small">
        לקופה שיש לה צג קטן שמציג מחיר. מגדירים <b>במחשב הקופה עצמו</b>, מתוך הקופה (משתמש הקופה), פעם אחת.
      </p>
      {!vfdSupported ? (
        <p className="small">הדפדפן הזה לא תומך — צריך Google Chrome במחשב Windows.</p>
      ) : (
        <>
          <div className="row gap-s wrap">
            <button
              className="btn primary"
              onClick={async () => {
                try {
                  await vfdPick()
                  setC(vfdCfg())
                  await vfdTest()
                  toast('✓ הצג חובר — אמור להופיע עליו TEST')
                } catch (e) {
                  if (e?.name !== 'NotFoundError') toast('לא הצלחתי להתחבר לצג: ' + (e.message || e), 'err')
                }
              }}
            >
              🔌 חבר צג
            </button>
            <button className="btn" disabled={!c.enabled} onClick={() => vfdTest().then(() => toast('נשלחה בדיקה לצג'))}>
              בדיקה
            </button>
            <Toggle label="פעיל" checked={c.enabled} onChange={(v) => upd({ enabled: v })} />
          </div>
          <div className="row gap-s wrap" style={{ marginTop: 8 }}>
            <Field label="מהירות (Baud)">
              <select value={c.baud} onChange={(e) => upd({ baud: Number(e.target.value) })}>
                {[2400, 4800, 9600, 19200, 38400, 115200].map((b) => (
                  <option key={b} value={b}>{b}</option>
                ))}
              </select>
            </Field>
            <Field label="סוג פקודות">
              <select value={c.proto} onChange={(e) => upd({ proto: e.target.value })}>
                <option value="escpos">ESC/POS (Epson) — ברירת מחדל</option>
                <option value="cd5220">CD5220</option>
              </select>
            </Field>
            <Field label="תווים בשורה">
              <select value={c.cols} onChange={(e) => upd({ cols: Number(e.target.value) })}>
                {[16, 20, 24, 40].map((n) => (
                  <option key={n} value={n}>{n}</option>
                ))}
              </select>
            </Field>
            <Toggle label="עברית (אם הצג תומך)" checked={c.heb} onChange={(v) => upd({ heb: v })} />
          </div>
          <p className="muted small">
            בלחיצה על "חבר צג" נפתחת רשימה — בוחרים את היציאה של הצג (למשל USB Serial / COM). אם בבדיקה מופיעים סימנים משובשים — מנסים מהירות אחרת או סוג פקודות אחר.
          </p>
        </>
      )}
    </div>
  )
}

// מגירת כסף — נפתחת אוטומטית בסוף מכירה במזומן. ההגדרה נשמרת במחשב הזה בלבד
function DrawerSettings() {
  const [c, setC] = useState(drawerCfg())
  const upd = (x) => {
    setDrawerCfg(x)
    setC(drawerCfg())
  }
  return (
    <div className="kiosk-install">
      <b>💰 מגירת כסף</b>
      <p className="small">
        נפתחת לבד בסוף מכירה <b>במזומן</b> בלבד. מגדירים <b>במחשב הקופה עצמו</b>, פעם אחת. המגירה מחוברת בדרך כלל למדפסת הקבלות או ישירות למחשב.
      </p>
      {!drawerSupported ? (
        <p className="small">הדפדפן הזה לא תומך — צריך Google Chrome במחשב Windows.</p>
      ) : (
        <>
          <div className="row gap-s wrap">
            <button
              className="btn primary"
              onClick={async () => {
                try {
                  await drawerPick()
                  setC(drawerCfg())
                  await openDrawer()
                  toast('✓ חובר — המגירה אמורה להיפתח עכשיו')
                } catch (e) {
                  if (e?.name !== 'NotFoundError') toast('לא הצלחתי להתחבר: ' + (e.message || e), 'err')
                }
              }}
            >
              🔌 חבר מגירה
            </button>
            <button
              className="btn"
              onClick={async () => {
                try {
                  const r = await scanDrawer((text) => confirmDlg(text, '✓ כן, נפתחה', '✗ לא — נסה הבא', 'primary'))
                  setC(drawerCfg())
                  if (r) toast(`✓ נמצאה! ${r.port} · ${r.label} — נשמר`)
                  else toast('לא נמצא שילוב שפותח את המגירה. נסה "חבר מגירה" ובחר יציאה אחרת, או שלח לי את דגם המחשב', 'err')
                } catch (e) {
                  if (e?.name !== 'NotFoundError') toast('שגיאה בחיפוש: ' + (e.message || e), 'err')
                }
              }}
            >
              🔎 חפש מגירה אוטומטית
            </button>
            <button className="btn" disabled={!c.enabled} onClick={() => openDrawer().then((ok) => toast(ok ? 'נשלחה פקודת פתיחה' : 'לא מחובר', ok ? undefined : 'err'))}>
              פתח לבדיקה
            </button>
            <Toggle label="פעיל" checked={c.enabled} onChange={(v) => upd({ enabled: v })} />
          </div>
          <div className="row gap-s wrap" style={{ marginTop: 8 }}>
            <Field label="מהירות (Baud)">
              <select value={c.baud} onChange={(e) => upd({ baud: Number(e.target.value) })}>
                {[9600, 19200, 38400, 57600, 115200].map((b) => (
                  <option key={b} value={b}>{b}</option>
                ))}
              </select>
            </Field>
            <Field label="שיטת פתיחה">
              <select value={c.method || 'escpos'} onChange={(e) => upd({ method: e.target.value })}>
                <option value="escpos">פקודת מדפסת (ESC/POS)</option>
                <option value="byte">שליחת תו ליציאה</option>
                <option value="dtr">פולס DTR</option>
                <option value="rts">פולס RTS</option>
              </select>
            </Field>
            <Field label="פין">
              <select value={c.pin} onChange={(e) => upd({ pin: Number(e.target.value) })}>
                <option value={0}>פין 2 (ברירת מחדל)</option>
                <option value={1}>פין 5</option>
              </select>
            </Field>
          </div>
          <p className="muted small">
            ב"חבר מגירה" בוחרים את היציאה של המדפסת או של המגירה (במחשב קופה עם שקע CD — היציאה של המגירה מופיעה בדרך כלל כ-COM). אם המגירה לא נפתחת — מנסים שיטת פתיחה אחרת, פין 5 או מהירות אחרת, ולוחצים "פתח לבדיקה" אחרי כל שינוי.
          </p>
        </>
      )}
    </div>
  )
}

// 👥 מיילים עם גישה למערכת — מנהל פותח מייל חדש / מסיר גישה
function MembersSettings() {
  const [rows, setRows] = useState(null)
  const [err, setErr] = useState('')
  const [email, setEmail] = useState('')
  const [pass, setPass] = useState('')
  const [busy, setBusy] = useState(false)
  const load = () =>
    listMembers()
      .then((r) => {
        setRows(r)
        setErr('')
      })
      .catch((e) => setErr(e.message))
  useEffect(() => {
    load()
  }, [])
  const add = async () => {
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email.trim())) return toast('כתובת מייל לא תקינה', 'err')
    if (pass && pass.length < 6) return toast('הסיסמה חייבת להיות לפחות 6 תווים', 'err')
    setBusy(true)
    try {
      const st = await addMember(email, pass)
      toast(
        st === 'created'
          ? '✓ המייל נפתח — אפשר להיכנס איתו עם הסיסמה שבחרת'
          : st === 'member'
            ? '✓ המייל כבר היה רשום — קיבל גישה'
            : '✓ אושר — ברגע שיירשם עם המייל הזה יקבל גישה'
      )
      setEmail('')
      setPass('')
      load()
    } catch (e) {
      toast(e.message, 'err')
    }
    setBusy(false)
  }
  return (
    <div className="card">
      <h3>👥 מיילים עם גישה לניהול</h3>
      <p className="muted small">
        כל מייל ברשימה יכול להתחבר לקופה מכל מחשב או טלפון ולראות את כל הנתונים. (קוד המוכר/מנהל בתוך הקופה — בנפרד, בטבלת המשתמשים.)
      </p>
      {err ? (
        <p className="small" style={{ color: '#b42318' }}>
          {err}
        </p>
      ) : !rows ? (
        <p className="muted small">טוען…</p>
      ) : (
        <table>
          <tbody>
            {rows.map((r) => (
              <tr key={r.email}>
                <td dir="ltr" style={{ textAlign: 'right' }}>
                  {r.email}
                </td>
                <td className="small">{r.status === 'invite' ? '⏳ ממתין להרשמה' : r.is_me ? '✓ אתה' : '✓ פעיל'}</td>
                <td>
                  {!r.is_me && (
                    <button
                      className="btn small danger"
                      onClick={async () => {
                        if (!(await confirmDlg(`להסיר את הגישה של ${r.email}?`, 'הסר'))) return
                        try {
                          await removeMember(r.email)
                          toast('הגישה הוסרה')
                          load()
                        } catch (e) {
                          toast(e.message, 'err')
                        }
                      }}
                    >
                      הסר
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <div className="row gap-s wrap" style={{ marginTop: 10 }}>
        <input dir="ltr" type="email" placeholder="מייל חדש" value={email} onChange={(e) => setEmail(e.target.value)} />
        <input dir="ltr" type="text" placeholder="סיסמה (6 תווים לפחות)" value={pass} onChange={(e) => setPass(e.target.value)} />
        <button className="btn primary" disabled={busy || !!err} onClick={add}>
          {busy ? '…' : '+ פתח מייל'}
        </button>
      </div>
      <p className="muted small">
        בלי סיסמה — המייל רק מאושר, והאדם נרשם בעצמו בכניסה הראשונה. אם המייל כבר רשום — הוא פשוט מקבל גישה.
      </p>
    </div>
  )
}

// ---------- כמה חנויות ----------
const SUPER_USER = { id: 'super-admin', name: 'מנהל מערכת', role: 'manager', active: true, perms: { void: true, topup: true, terminal: true, drawer: true, reports: true } }

function StoreWaiting({ store, email }) {
  const pending = store.status === 'pending'
  return (
    <div className="login">
      <div className="login-box">
        <div className="login-logo">ת</div>
        <h1>{store.name || 'תתבוס'}</h1>
        {pending ? (
          <>
            <h3>⏳ החנות ממתינה לאישור</h3>
            <p className="muted">ההרשמה התקבלה. ברגע שהחנות תאושר תוכל להתחיל לעבוד — אין צורך להירשם שוב.</p>
          </>
        ) : (
          <>
            <h3>⛔ החנות חסומה</h3>
            <p className="muted">הגישה לחנות הזו הושהתה. לפרטים פנה למנהל המערכת.</p>
          </>
        )}
        <p className="muted small" dir="ltr">{email}</p>
        <button className="btn primary big" onClick={() => location.reload()}>
          🔄 בדוק שוב
        </button>
        <button className="btn" onClick={() => cloudLogout()}>
          התנתק
        </button>
      </div>
      <ToastHost />
    </div>
  )
}

// מנהל-על בלי חנות: רק רשימת החנויות
function SuperConsole({ sync }) {
  return (
    <div className="app">
      <header className="top">
        <div className="brand">
          <span className="logo">ת</span>
          <span>תתבוס — ניהול מערכת</span>
        </div>
        <div className="top-end">
          <span className="small" dir="ltr" style={{ opacity: 0.8 }}>{sync.email}</span>
          <button className="btn small" style={{ color: '#1d2433' }} onClick={() => cloudLogout()}>
            התנתק
          </button>
        </div>
      </header>
      <main>
        <div className="settings">
          <StoresAdmin />
        </div>
      </main>
      <ToastHost />
      <ConfirmHost />
      <SimilarHost />
    </div>
  )
}

// כניסה/יציאה מחנות. שינויים מקומיים שלא נשלחו (למשל ממכשיר שהיה מחובר לחנות אחרת) — שואלים לפני שמוחקים
async function enterStore(id) {
  try {
    await adminEnterStore(id)
  } catch (e) {
    if (!e.unsynced) return toast(e.message, 'err')
    const ok = await confirmDlg(
      `במכשיר הזה יש ${e.unsynced} שינויים מקומיים שלא נשלחו לשרת (מהחנות שהמכשיר היה מחובר אליה קודם). הם יימחקו מהמכשיר — להמשיך?`,
      'המשך',
      'ביטול',
      'primary'
    )
    if (ok) adminEnterStore(id, true).catch((x) => toast(x.message, 'err'))
  }
}

const STATUS_LABEL = { pending: '⏳ ממתין לאישור', active: '✓ פעיל', blocked: '⛔ חסום' }

function StoresAdmin() {
  const [rows, setRows] = useState(null)
  const [err, setErr] = useState('')
  const [open, setOpen] = useState(null) // store id → רשימת מיילים
  const [mails, setMails] = useState([])
  const [q, setQ] = useState('')
  // סריקות חשבוניות לפי חודש — לחיוב הלקוחות
  const [month, setMonth] = useState(() => new Date().toISOString().slice(0, 7))
  const [usage, setUsage] = useState(null) // Map store_id → stats | 'missing'
  const [rates, setRates] = useState(() => {
    try {
      return { in: 3, out: 15, usd: 3.7, ...JSON.parse(localStorage.getItem('tt_scan_rates') || '{}') }
    } catch {
      return { in: 3, out: 15, usd: 3.7 }
    }
  })
  const setRate = (k, v) => {
    const n = { ...rates, [k]: v }
    setRates(n)
    try {
      localStorage.setItem('tt_scan_rates', JSON.stringify(n))
    } catch {}
  }
  const loadUsage = async (m = month) => {
    const [y, mm] = m.split('-').map(Number)
    const from = new Date(y, mm - 1, 1).toISOString()
    const to = new Date(y, mm, 1).toISOString()
    const { data, error } = await sb.rpc('tt_admin_scan_stats', { p_from: from, p_to: to })
    if (error) return setUsage(/tt_admin_scan_stats|Could not find/i.test(error.message) ? 'missing' : null)
    setUsage(new Map((data || []).map((x) => [x.store_id, x])))
  }
  useEffect(() => {
    loadUsage(month)
  }, [month])
  const costUsd = (u) => (u ? (Number(u.input_tokens) * rates.in + Number(u.output_tokens) * rates.out) / 1e6 : 0)
  // ממוצע לסריקה שנמדדה (בכל החנויות בחודש) — להערכת סריקות ישנות
  const avgUsd = (() => {
    if (!(usage instanceof Map)) return 0
    let c = 0
    let n = 0
    for (const u of usage.values()) {
      c += costUsd(u)
      n += Number(u.scans) - Number(u.backfill || 0)
    }
    return n ? c / n : 0
  })()
  const load = async () => {
    const { data, error } = await sb.rpc('tt_admin_stores')
    if (error) return setErr(/tt_admin_stores|Could not find/i.test(error.message) ? 'צריך להריץ את multi-store.sql ב-Supabase' : error.message)
    setErr('')
    setRows(data || [])
  }
  useEffect(() => {
    load()
    const t = setInterval(load, 30000)
    return () => clearInterval(t)
  }, [])
  const call = async (fn, args, okMsg) => {
    const { error } = await sb.rpc(fn, args)
    if (error) return toast(error.message, 'err')
    if (okMsg) toast(okMsg)
    load()
  }
  const showMails = async (id) => {
    if (open === id) return setOpen(null)
    setOpen(id)
    setMails([])
    const { data, error } = await sb.rpc('tt_admin_members', { p_store: id })
    if (error) return toast(error.message, 'err')
    setMails(data || [])
  }
  const reset = async (email) => {
    if (!(await confirmDlg(`לשלוח ל-${email} מייל עם קישור לבחירת סיסמה חדשה?`, '📧 שלח', 'ביטול', 'primary'))) return
    try {
      await sendPasswordReset(email)
      toast('✓ נשלח מייל שחזור ל-' + email)
    } catch (e) {
      toast(e.message, 'err')
    }
  }
  const shown = (rows || []).filter((r) => !q || (r.name + ' ' + (r.owner_email || '') + ' ' + (r.phone || '')).toLowerCase().includes(q.toLowerCase()))
  const pendingN = (rows || []).filter((r) => r.status === 'pending').length
  return (
    <div className="card">
      <h3>
        🏪 חנויות {rows ? `(${rows.length})` : ''} {pendingN > 0 && <span className="badge-warn">{pendingN} ממתינות לאישור</span>}
      </h3>
      {err && <p className="err small">{err}</p>}
      {!rows && !err && <p className="muted small">טוען…</p>}
      <div className="scan-usage">
        <b>🧾 סריקות חשבוניות בחודש</b>
        <input type="month" value={month} onChange={(e) => e.target.value && setMonth(e.target.value)} />
        <span className="muted small">
          מחיר Claude ל-מיליון טוקנים: קלט $
          <input className="rate" inputMode="decimal" value={rates.in} onChange={(e) => setRate('in', Number(e.target.value) || 0)} /> פלט $
          <input className="rate" inputMode="decimal" value={rates.out} onChange={(e) => setRate('out', Number(e.target.value) || 0)} /> · דולר = ₪
          <input className="rate" inputMode="decimal" value={rates.usd} onChange={(e) => setRate('usd', Number(e.target.value) || 0)} />
        </span>
        {usage === 'missing' && <span className="err small">צריך להריץ את scan-usage.sql ב-Supabase</span>}
        {usage instanceof Map && (
          <span className="small">
            סה״כ: {[...usage.values()].reduce((a, u) => a + Number(u.scans), 0)} סריקות · ${[...usage.values()].reduce((a, u) => a + costUsd(u) + Number(u.backfill || 0) * avgUsd, 0).toFixed(2)}
          </span>
        )}
      </div>
      {rows && rows.length > 5 && <input placeholder="🔍 חיפוש חנות / מייל / טלפון" value={q} onChange={(e) => setQ(e.target.value)} />}
      {shown.map((r) => (
        <div key={r.id} className={'store-row ' + r.status}>
          <div className="store-main">
            <b>{r.name || '(בלי שם)'}</b> <span className="small">{STATUS_LABEL[r.status]}</span>
            {r.is_mine && <span className="small"> · 🛠 אתה בתוכה</span>}
            <div className="muted small">
              <span dir="ltr">{r.owner_email}</span>
              {r.phone ? ' · ' + r.phone : ''} · נרשמה {fmtDT(r.created_at)}
            </div>
            <div className="muted small">
              {r.members} מיילים · {r.records} רשומות{r.last_activity ? ' · פעילות אחרונה ' + fmtDT(r.last_activity) : ''}
            </div>
            {usage instanceof Map &&
              (() => {
                const u = usage.get(r.id)
                if (!u) return <div className="small">🧾 0 סריקות בחודש</div>
                const old = Number(u.backfill || 0) // סריקות מלפני המעקב — בלי נתוני עלות
                const tracked = Number(u.scans) - old
                const usd = costUsd(u) + old * avgUsd // לסריקות הישנות: לפי הממוצע של הסריקות שנמדדו
                return (
                  <div className="small scan-line">
                    🧾 <b>{u.scans}</b> סריקות ({u.pages} עמודים{Number(u.scans) - Number(u.ok_scans) ? `, ${Number(u.scans) - Number(u.ok_scans)} נכשלו` : ''}) · עלות משוערת <b>${usd.toFixed(2)}</b> ≈ ₪{(usd * rates.usd).toFixed(2)}
                    {tracked > 0 && ` · ממוצע ₪${((costUsd(u) * rates.usd) / tracked).toFixed(2)} לסריקה`}
                    {old > 0 && <span className="muted"> · מתוכן {old} מלפני המעקב{avgUsd ? ' (עלות לפי ממוצע)' : ' (בלי נתוני עלות)'}</span>}
                  </div>
                )
              })()}
          </div>
          <div className="row gap-s wrap">
            {r.status === 'pending' && (
              <button className="btn small primary" onClick={() => call('tt_admin_set_status', { p_store: r.id, p_status: 'active' }, '✓ החנות אושרה')}>
                ✓ אשר
              </button>
            )}
            {r.status === 'active' && (
              <button
                className="btn small danger"
                onClick={async () =>
                  (await confirmDlg(`לחסום את "${r.name}"? הם לא יוכלו לעבוד עד שתבטל את החסימה.`, 'חסום')) &&
                  call('tt_admin_set_status', { p_store: r.id, p_status: 'blocked' }, 'החנות נחסמה')
                }
              >
                ⛔ חסום
              </button>
            )}
            {r.status === 'blocked' && (
              <button className="btn small" onClick={() => call('tt_admin_set_status', { p_store: r.id, p_status: 'active' }, '✓ החסימה בוטלה')}>
                בטל חסימה
              </button>
            )}
            <button className="btn small" onClick={() => showMails(r.id)}>
              📧 מיילים
            </button>
            {!r.is_mine && (
              <button
                className="btn small"
                onClick={async () =>
                  (await confirmDlg(`להיכנס לנתונים של "${r.name}"? הנתונים של החנות הנוכחית במכשיר הזה יוחלפו (הם שמורים בשרת).`, 'היכנס', 'ביטול', 'primary')) &&
                  enterStore(r.id)
                }
              >
                🔎 היכנס לנתונים
              </button>
            )}
            <label className="chk small">
              <input
                type="checkbox"
                checked={r.features?.invoice_scan === true}
                onChange={(e) => call('tt_admin_set_feature', { p_store: r.id, p_key: 'invoice_scan', p_on: e.target.checked }, e.target.checked ? 'סריקת חשבוניות הופעלה' : 'סריקת חשבוניות כובתה')}
              />
              סריקת חשבוניות (עולה כסף)
            </label>
          </div>
          {open === r.id && (
            <div className="store-mails">
              {!mails.length && <span className="muted small">טוען…</span>}
              {mails.map((m) => (
                <div key={m.email} className="row space gap-s">
                  <span dir="ltr" className="small">
                    {m.email} {m.is_owner ? '(בעלים)' : ''}
                  </span>
                  <button className="btn small" onClick={() => reset(m.email)}>
                    📧 שלח שחזור סיסמה
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      ))}
    </div>
  )
}
