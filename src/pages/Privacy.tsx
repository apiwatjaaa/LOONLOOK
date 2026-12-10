import { useState } from 'react'
import { Link } from 'react-router-dom'
import { deleteAllData, readConsent, withdrawConsent } from '../lib/consent'

// หน้านโยบายความเป็นส่วนตัว (PDPA): บอกว่าเว็บใช้ข้อมูล/รูปอะไร เก็บที่ไหน และลบได้อย่างไร
const SECTIONS: { title: string; items: string[] }[] = [
  {
    title: 'ข้อมูลที่เราใช้',
    items: [
      'ภาพจากกล้อง — ใช้หาตำแหน่งร่างกายและเสื้อผ้า เพื่อสวมชุดบนตัวคุณแบบเรียลไทม์',
      'รูปที่คุณกดถ่าย — เก็บไว้ในแกลเลอรีให้ดูย้อนหลัง',
      'รูปลายผ้า/รูปเสื้อที่คุณอัปโหลด — ใช้ทำชุดในสตูดิโอ',
      'ชุดที่บันทึกไว้ และการตั้งค่า (เช่น หุ่นหญิง/หุ่นชาย)',
    ],
  },
  {
    title: 'เก็บไว้ที่ไหน',
    items: [
      'ทุกอย่างประมวลผลและเก็บในเบราว์เซอร์บนเครื่องของคุณเท่านั้น (localStorage)',
      'ไม่มีการส่งภาพหรือข้อมูลขึ้นเซิร์ฟเวอร์ ไม่แชร์ให้ใคร และไม่ใช้โฆษณา',
      'ภาพจากกล้องที่ไม่ได้กดถ่าย จะไม่ถูกบันทึกเลย',
    ],
  },
  {
    title: 'สิทธิ์ของคุณ',
    items: [
      'ไม่ยินยอมก็ได้ — ยังใช้สตูดิโอออกแบบชุดได้ตามปกติ แต่จะเปิดกล้องไม่ได้',
      'ถอนความยินยอมได้ทุกเมื่อ ด้วยปุ่มด้านล่าง',
      'ลบรูปทีละรูปได้ที่หน้าแกลเลอรี หรือลบข้อมูลทั้งหมดได้ด้วยปุ่มด้านล่าง',
    ],
  },
]

function Privacy() {
  const [consent, setConsent] = useState(readConsent)
  const [done, setDone] = useState('')

  return (
    <section className="mx-auto w-full max-w-3xl flex-1 px-6 py-12 sm:py-16">
      <p className="font-wordmark text-sm italic text-muted">Privacy · PDPA</p>
      <h1 className="mt-2 font-heading text-3xl text-ink sm:text-4xl">นโยบายความเป็นส่วนตัว</h1>
      <p className="mt-3 text-muted">
        ลองลุคใช้กล้องและรูปภาพของคุณ จึงต้องขออนุญาตก่อนตาม พ.ร.บ.คุ้มครองข้อมูลส่วนบุคคล (PDPA) — หน้านี้บอกว่าเราใช้อะไร
        เก็บไว้ที่ไหน และคุณลบได้อย่างไร
      </p>

      <div className="mt-10 flex flex-col gap-8">
        {SECTIONS.map((s, i) => (
          <div key={s.title} className="border-t border-line pt-6">
            <h2 className="flex items-baseline gap-3 font-heading text-xl text-ink">
              <span className="font-wordmark text-base italic text-muted">0{i + 1}</span>
              {s.title}
            </h2>
            <ul className="mt-3 flex flex-col gap-2 text-sm text-ink/80">
              {s.items.map((t) => (
                <li key={t} className="flex gap-2">
                  <span aria-hidden className="mt-2 h-1 w-1 shrink-0 rounded-full bg-ink/40" />
                  {t}
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>

      <div className="mt-10 rounded-2xl bg-ivory p-6">
        <p className="text-sm text-ink">
          สถานะ:{' '}
          {consent ? (
            <>ยินยอมแล้ว เมื่อ {new Date(consent.at).toLocaleString('th-TH')}</>
          ) : (
            <>ยังไม่ได้ให้ความยินยอม (ให้ได้ที่หน้า <Link to="/tryon" className="underline">ลองสวม</Link>)</>
          )}
        </p>
        <div className="mt-4 flex flex-wrap gap-2">
          {consent && (
            <button
              type="button"
              className="btn btn-secondary h-10 px-5 text-sm"
              onClick={() => {
                withdrawConsent()
                setConsent(null)
                setDone('ถอนความยินยอมแล้ว — ครั้งหน้าที่เปิดกล้องจะถามใหม่')
              }}
            >
              ถอนความยินยอม
            </button>
          )}
          <button
            type="button"
            className="btn btn-primary h-10 px-5 text-sm"
            onClick={() => {
              if (!window.confirm('ลบรูปในแกลเลอรี ชุดที่บันทึก และการตั้งค่าทั้งหมดในเครื่องนี้?')) return
              deleteAllData()
              setConsent(null)
              setDone('ลบข้อมูลทั้งหมดในเครื่องนี้แล้ว')
            }}
          >
            ลบข้อมูลทั้งหมดของฉัน
          </button>
        </div>
        {done && (
          <p role="status" className="mt-3 text-sm text-muted">
            {done}
          </p>
        )}
      </div>
    </section>
  )
}

export default Privacy
