// ============================================================
// תתבוס — ניווט במקלדת
// Enter בשדה → עובר לשדה הבא (בתוך החלון / הטופס).
// Enter בשדה האחרון → לוחץ על כפתור האישור, רק אם כל שדות החובה מלאים.
//   אם חסר שדה חובה — הודעה, והסמן עובר אליו.
// הגנה מלחיצה כפולה על כפתורי אישור/תשלום (שלא יחויב פעמיים).
// שדה שיש לו טיפול משלו ב-Enter (חיפוש, סריקה, קוד) — לא נוגעים בו.
// ============================================================
import { toast } from './ui.jsx'

const FIELD_SEL = 'input:not([type=hidden]):not([type=checkbox]):not([type=radio]):not([type=file]):not([type=button]):not([type=submit]):not([disabled]):not([readonly]), select:not([disabled]), textarea:not([disabled])'
const CONFIRM_SEL = 'button.primary, button.green, button[type=submit]'

function visible(el) {
  return !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length)
}
function reactProps(el) {
  const k = Object.keys(el).find((x) => x.startsWith('__reactProps'))
  return k ? el[k] : null
}
function isEmpty(el) {
  if (el.tagName === 'SELECT') return !el.value
  return !String(el.value || '').trim()
}
function label(el) {
  const f = el.closest('.field')
  const t = f?.querySelector(':scope > span')?.textContent || el.placeholder || el.name || ''
  return t.replace(/\(חובה\)/g, '').trim()
}

let lastConfirm = { el: null, at: 0 }

export function installEnterNav() {
  if (typeof window === 'undefined' || window.__ttEnterNav) return
  window.__ttEnterNav = true

  window.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || e.defaultPrevented || e.ctrlKey || e.altKey || e.metaKey || e.shiftKey || e.isComposing) return
    const el = e.target
    if (!(el instanceof HTMLElement) || !el.matches(FIELD_SEL)) return
    if (el.tagName === 'TEXTAREA') return // Enter = שורה חדשה
    if (el.dataset.enter === 'off') return
    const p = reactProps(el)
    if (p && (p.onKeyDown || p.onKeyUp || p.onKeyPress)) return // לשדה יש טיפול משלו

    const box = el.closest('.modal, form, .page, .login-box')
    if (!box) return
    const fields = [...box.querySelectorAll(FIELD_SEL)].filter(visible)
    const i = fields.indexOf(el)
    if (i < 0) return
    e.preventDefault()

    if (i < fields.length - 1) {
      const next = fields[i + 1]
      next.focus()
      if (next.select && next.tagName === 'INPUT') try { next.select() } catch {}
      return
    }

    // שדה אחרון → אישור, רק אם הכול מלא
    const missing = fields.find((f) => (f.required || f.getAttribute('aria-required') === 'true') && isEmpty(f))
    if (missing) {
      toast('חסר: ' + (label(missing) || 'שדה חובה'), 'err')
      missing.focus()
      return
    }
    const btns = [...box.querySelectorAll(CONFIRM_SEL)].filter((b) => visible(b) && !b.closest('.modal-head'))
    const btn = btns[btns.length - 1]
    if (!btn) return
    if (btn.disabled) {
      toast('אי אפשר לאשר עדיין — בדוק שכל הפרטים מולאו', 'err')
      return
    }
    btn.click()
  })

  // מניעת לחיצה כפולה על כפתור אישור / תשלום
  window.addEventListener(
    'click',
    (e) => {
      const b = e.target instanceof Element ? e.target.closest('button.big, button[type=submit]') : null
      if (!b) return
      const now = performance.now()
      if (lastConfirm.el === b && now - lastConfirm.at < 500) {
        e.preventDefault()
        e.stopPropagation()
        return
      }
      lastConfirm = { el: b, at: now }
    },
    true
  )
}
