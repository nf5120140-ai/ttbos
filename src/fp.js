// ============================================================
// תתבוס — חיבור לקורא טביעות אצבע (דרך "גשר" מקומי במחשב הקופה)
//
// הדפדפן לא יכול לדבר ישירות עם קורא USB, לכן תוכנה קטנה רצה ברקע
// במחשב (Windows) ומאזינה ב-http://127.0.0.1:17575 . אם הגשר לא רץ —
// כל אפשרויות האצבע פשוט לא מוצגות, והכל עובד עם קודים כרגיל.
//
// פרוטוקול הגשר (JSON):
//   GET  /status                       → { ready: true, device: "ZK9500" }
//   POST /load     { users:[{id, templates:[base64]}] }  → { ok: true, count }
//   POST /identify { timeoutMs }       → { userId, score }  |  { error }
//   POST /enroll   { presses: 3 }      → { template: base64 } |  { error }
//   הגשר חייב לענות ל-OPTIONS עם CORS + Access-Control-Allow-Private-Network: true
//
// שני סוגי גשר:
//   • קורא עם SDK (ZK9500 וכו') — שומר תבניות ביומטריות אצל המוכר.
//   • קורא Windows Hello (mode: "winhello", ראה fpBridgeFiles.js) — האצבעות רשומות
//     ב-Windows, ואצל המוכר נשמר רק מפתח "winhello:<SID>:<אצבע>". ב-/enroll נשלח גם userId
//     כדי שהגשר יסרב לקשר אצבע שכבר שייכת למוכר אחר.
// ============================================================
import { useEffect, useState } from 'react'
import { list, subscribe } from './db.js'

const BASE = 'http://127.0.0.1:17575'
let state = { ready: false, device: '', mode: '', checked: false }

// קודי שגיאה מהגשר → הודעה בעברית
const ERRORS = {
  TIMEOUT: 'לא הונחה אצבע — נסה שוב',
  NO_MATCH: 'האצבע לא מוכרת ל-Windows. קודם רושמים אותה ב-Windows Hello',
  NOT_LINKED: 'האצבע לא משויכת לאף מוכר בתתבוס',
  BAD_CAPTURE: 'האצבע לא נקלטה טוב — הנח שוב, ישר ובלחיצה קלה',
  DUPLICATE: 'האצבע הזאת כבר משויכת למוכר אחר',
  NO_DEVICE: 'קורא טביעות לא נמצא',
  FORBIDDEN: 'הגשר חסם את הבקשה (כתובת לא מורשית)',
}
const errText = (e) => ERRORS[e] || (String(e).startsWith('ERROR_') ? 'שגיאת קורא: ' + e : e)
const listeners = new Set()
let loadedSig = ''

function set(p) {
  state = { ...state, ...p }
  listeners.forEach((f) => f(state))
}

async function call(path, body, timeoutMs = 2000) {
  const ctrl = new AbortController()
  const t = setTimeout(() => ctrl.abort(), timeoutMs)
  try {
    const r = await fetch(BASE + path, {
      method: body ? 'POST' : 'GET',
      headers: body ? { 'Content-Type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
      signal: ctrl.signal,
      targetAddressSpace: 'local',
    })
    const j = await r.json()
    if (j.error) throw new Error(errText(j.error))
    return j
  } finally {
    clearTimeout(t)
  }
}

async function loadTemplates(force = false) {
  const users = list('user')
    .filter((u) => u.active !== false && Array.isArray(u.fpTemplates) && u.fpTemplates.length)
    .map((u) => ({ id: u.id, templates: u.fpTemplates }))
  const sig = JSON.stringify(users.map((u) => [u.id, u.templates.length, u.templates[0]?.slice(0, 16)]))
  if (!force && sig === loadedSig) return
  await call('/load', { users }, 5000)
  loadedSig = sig
}

export async function fpCheck() {
  try {
    const s = await call('/status', null, 800)
    set({ ready: !!s.ready, device: s.device || '', mode: s.mode || '', checked: true })
    if (s.ready) await loadTemplates(true)
  } catch {
    set({ ready: false, checked: true })
  }
  return state.ready
}

let started = false
function start() {
  if (started || typeof window === 'undefined' || location.protocol === 'file:') return
  started = true
  fpCheck()
  setInterval(() => !state.ready && fpCheck(), 30000)
  // כשמוכרים / טביעות משתנים — טוענים מחדש לגשר
  subscribe(() => state.ready && loadTemplates().catch(() => {}))
}

export function useFingerprint() {
  const [s, setS] = useState(state)
  useEffect(() => {
    start()
    listeners.add(setS)
    setS(state)
    return () => listeners.delete(setS)
  }, [])
  return s
}

/** מחכה לאצבע ומחזיר {userId} של המזוהה */
export async function fpIdentify(timeoutMs = 15000) {
  await loadTemplates()
  const r = await call('/identify', { timeoutMs }, timeoutMs + 3000)
  if (!r.userId) throw new Error('האצבע לא מזוהה — נסה שוב')
  return r
}

/** רישום אצבע (3 הנחות, או הנחה אחת ב-Windows Hello) — מחזיר תבנית/מפתח לשמירה אצל המשתמש */
export async function fpEnroll(userId) {
  await loadTemplates().catch(() => {})
  const r = await call('/enroll', { presses: 3, userId: userId || null }, 60000)
  if (!r.template) throw new Error('הרישום נכשל — נסה שוב')
  return r.template
}
