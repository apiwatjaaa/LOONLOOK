import { useState } from 'react'
import { useInstall } from '../lib/pwa'

// ปุ่ม "ติดตั้งแอป": แอนดรอยด์/คอม = เปิดหน้าต่างติดตั้งเลย · ไอโฟน/ไอแพด = บอกวิธีกดแชร์
function InstallApp({ className = '' }: { className?: string }) {
  const { canPrompt, installed, ios, install } = useInstall()
  const [help, setHelp] = useState(false)
  if (installed) return null
  if (!canPrompt && !ios) return null

  return (
    <div className={`flex flex-col items-start gap-2 ${className}`}>
      <button
        type="button"
        onClick={() => (canPrompt ? install() : setHelp((v) => !v))}
        className="btn h-11 bg-ink px-5 text-sm text-white"
      >
        ติดตั้งแอป Long Look
      </button>
      {help && (
        <p className="max-w-xs text-xs leading-relaxed text-muted">
          ใน Safari กดปุ่ม <span className="text-ink">แชร์</span> (สี่เหลี่ยมมีลูกศรขึ้น) → เลื่อนหา{' '}
          <span className="text-ink">"เพิ่มไปยังหน้าจอโฮม"</span> → กด <span className="text-ink">เพิ่ม</span>
          <br />
          แอปจะอยู่บนหน้าจอเหมือนแอปทั่วไป เปิดแล้วเต็มจอ
        </p>
      )}
    </div>
  )
}

export default InstallApp
