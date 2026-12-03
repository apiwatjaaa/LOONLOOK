// ดาวน์โหลดไฟล์ AI "แยกเสื้อผ้า" มาเก็บในเว็บเอง (public/mediapipe) ตอน build
// เว็บจะได้ไม่ต้องไปโหลดจาก Google ตอนผู้ใช้เปิดหน้าลองสวม
// ถ้ามีไฟล์อยู่แล้วจะข้าม / ถ้าโหลดไม่ได้ (ไม่มีเน็ต) จะแค่เตือน แล้ว build ต่อ — เว็บยังถอยไปโหลดจาก Google ได้
import { existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs'

const URL =
  'https://storage.googleapis.com/mediapipe-models/image_segmenter/selfie_multiclass_256x256/float32/latest/selfie_multiclass_256x256.tflite'
const OUT = 'public/mediapipe/selfie_multiclass_256x256.tflite'

if (existsSync(OUT) && statSync(OUT).size > 1_000_000) {
  console.log('[fetch-model] มีไฟล์อยู่แล้ว ข้าม')
} else {
  try {
    const res = await fetch(URL)
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const buf = Buffer.from(await res.arrayBuffer())
    mkdirSync('public/mediapipe', { recursive: true })
    writeFileSync(OUT, buf)
    console.log(`[fetch-model] ดาวน์โหลดแล้ว ${(buf.length / 1e6).toFixed(1)} MB`)
  } catch (err) {
    console.warn('[fetch-model] ดาวน์โหลดไม่สำเร็จ (เว็บจะโหลดจาก Google แทน):', err.message)
  }
}
