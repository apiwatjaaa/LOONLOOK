// ความยินยอมตาม PDPA (พ.ร.บ.คุ้มครองข้อมูลส่วนบุคคล พ.ศ. 2562)
// เก็บไว้ในเครื่องผู้ใช้เท่านั้น (localStorage) — เว็บนี้ไม่มีเซิร์ฟเวอร์เก็บข้อมูล

const CONSENT_KEY = 'longlook:pdpa-consent'
export const CONSENT_VERSION = 1 // เปลี่ยนเลขเมื่อแก้นโยบาย → ขอความยินยอมใหม่

export type Consent = { version: number; at: string }

export function readConsent(): Consent | null {
  try {
    const raw = localStorage.getItem(CONSENT_KEY)
    const c = raw ? (JSON.parse(raw) as Consent) : null
    return c && c.version === CONSENT_VERSION ? c : null
  } catch {
    return null
  }
}

export function giveConsent(): Consent {
  const c = { version: CONSENT_VERSION, at: new Date().toISOString() }
  localStorage.setItem(CONSENT_KEY, JSON.stringify(c))
  return c
}

export function withdrawConsent() {
  localStorage.removeItem(CONSENT_KEY)
}

/** ลบข้อมูลทั้งหมดของเว็บนี้ในเครื่อง (รูปในแกลเลอรี ชุดที่บันทึก การตั้งค่า ความยินยอม) */
export function deleteAllData() {
  Object.keys(localStorage)
    .filter((k) => k.startsWith('longlook'))
    .forEach((k) => localStorage.removeItem(k))
}
