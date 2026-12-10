import { FilesetResolver, ImageSegmenter, PoseLandmarker } from '@mediapipe/tasks-vision'
import { CLOTHES } from './clothesSegmenter'

// "ใช้รูปเสื้อทั้งตัว": ตัดเฉพาะตัวเสื้อออกจากรูปที่อัปโหลด (เช่น รูปเสื้อบอล)
// แล้ววัดขนาดลำตัวเสื้อ เพื่อเอาไปวางให้พอดีไหล่คนในกล้อง
//
// วิธีตัด: 1) ให้ AI แยกเสื้อผ้า (ใช้ได้ดีกับรูปคนใส่เสื้อ)
//          2) ถ้า AI หาไม่เจอ (เช่น รูปเสื้อวางพื้น) → ลบพื้นหลังด้วยสีมุมรูป

export type ShirtCut = {
  canvas: HTMLCanvasElement // รูปเสื้อที่ตัดแล้ว (ครอปพอดีตัวเสื้อ พื้นโปร่งใส)
  bg: string // สีหลักของเสื้อ ใช้เติมส่วนที่รูปไม่ครอบคลุม
  torsoW: number // ความกว้างลำตัวเสื้อ (พิกเซลใน canvas) ช่วงใต้แขน
  cx: number // แกนกลางลำตัวเสื้อ (พิกเซลใน canvas)
  neckY: number // ขอบบนคอเสื้อข้างคอ (พิกเซลใน canvas) ใช้วางคอเสื้อให้ตรงคอหุ่น
  collar: string // สีปกคอเสื้อ (เช่น ปกขาวของเสื้อบอล) ถ้าไม่มีปกสีอื่น = สีเสื้อ
}

const MAX = 512

const MODEL_LOCAL = '/mediapipe/selfie_multiclass_256x256.tflite'
const MODEL_REMOTE =
  'https://storage.googleapis.com/mediapipe-models/image_segmenter/selfie_multiclass_256x256/float32/latest/selfie_multiclass_256x256.tflite'

// หาท่าทางคนในรูปที่อัปโหลด (โหมด IMAGE) → รู้ว่าไหล่/สะโพกอยู่ตรงไหน ใช้หาชายเสื้อ
let posePromise: Promise<PoseLandmarker> | null = null
function getImagePose() {
  if (!posePromise) {
    posePromise = FilesetResolver.forVisionTasks('/mediapipe/wasm').then((fileset) =>
      PoseLandmarker.createFromOptions(fileset, {
        baseOptions: { modelAssetPath: '/mediapipe/pose_landmarker_lite.task', delegate: 'CPU' },
        runningMode: 'IMAGE',
        numPoses: 1,
      }),
    )
    posePromise.catch(() => {
      posePromise = null
    })
  }
  return posePromise
}

/** ไหล่/สะโพก (พิกเซล) ของคนในรูป หรือ null ถ้าไม่มีคน (เช่น รูปเสื้อวางพื้น) */
async function bodyLine(canvas: HTMLCanvasElement): Promise<{ shoulderY: number; hipY: number } | null> {
  try {
    const pose = await getImagePose()
    const lm = pose.detect(canvas).landmarks[0]
    if (!lm) return null
    const ok = (i: number) => (lm[i].visibility ?? 1) > 0.5
    if (!ok(11) || !ok(12) || !ok(23) || !ok(24)) return null
    const shoulderY = ((lm[11].y + lm[12].y) / 2) * canvas.height
    const hipY = ((lm[23].y + lm[24].y) / 2) * canvas.height
    return hipY - shoulderY > 10 ? { shoulderY, hipY } : null
  } catch {
    return null
  }
}

let segPromise: Promise<ImageSegmenter> | null = null
function getImageSegmenter() {
  if (!segPromise) {
    // แยกตัวจากของหน้ากล้อง (โหมด IMAGE ใช้กับรูปนิ่ง ไม่ต้องมีเวลาเฟรม)
    const make = (path: string) =>
      FilesetResolver.forVisionTasks('/mediapipe/wasm').then((fileset) =>
        ImageSegmenter.createFromOptions(fileset, {
          baseOptions: { modelAssetPath: path, delegate: 'CPU' },
          runningMode: 'IMAGE',
          outputConfidenceMasks: true,
          outputCategoryMask: false,
        }),
      )
    segPromise = make(MODEL_LOCAL).catch(() => make(MODEL_REMOTE))
    segPromise.catch(() => {
      segPromise = null
    })
  }
  return segPromise
}

function loadImage(src: string) {
  return new Promise<HTMLImageElement>((resolve, reject) => {
    const img = new Image()
    img.onload = () => resolve(img)
    img.onerror = () => reject(new Error('โหลดรูปเสื้อไม่สำเร็จ'))
    img.src = src
  })
}

/** ค่าความเป็นเสื้อผ้า 0–1 ต่อพิกเซล จาก AI (null = ใช้ไม่ได้) */
async function aiAlpha(canvas: HTMLCanvasElement): Promise<Float32Array | null> {
  try {
    const seg = await getImageSegmenter()
    const res = seg.segment(canvas)
    const m = res.confidenceMasks?.[CLOTHES]
    if (!m || m.width !== canvas.width || m.height !== canvas.height) {
      res.close()
      return null
    }
    const values = new Float32Array(m.getAsFloat32Array())
    res.close()
    return values
  } catch {
    return null
  }
}

/** ลบพื้นหลังด้วยสีมุมรูป: ยิ่งต่างจากสีพื้นหลังมาก ยิ่งทึบ */
function colorAlpha(d: Uint8ClampedArray, w: number, h: number): Float32Array {
  // ลบพื้นหลังแบบ "ไล่ลามจากขอบรูป" (flood fill): เริ่มจากขอบรูป ลามไปพิกเซลข้าง ๆ
  // ที่สีแทบเหมือนพื้นหลัง (รูปสินค้าพื้นเรียบ) และใกล้กับพิกเซลก่อนหน้า → ขอบเสื้อ (เส้น/เงา) จะกั้นไว้
  // เสื้อสีขาวบนพื้นขาวจึงไม่ถูกลบทั้งตัว (เดิมลบทุกพิกเซลที่สีเหมือนมุมรูป → เสื้อขาวหายหมด)
  const at = (x: number, y: number) => (y * w + x) * 4
  const corners = [at(1, 1), at(w - 2, 1), at(1, h - 2), at(w - 2, h - 2)]
  const bg = [0, 1, 2].map((c) => corners.reduce((s, i) => s + d[i + c], 0) / 4)
  const distBg = (i: number) => Math.hypot(d[i * 4] - bg[0], d[i * 4 + 1] - bg[1], d[i * 4 + 2] - bg[2])
  const step = (a: number, b: number) =>
    Math.hypot(d[a * 4] - d[b * 4], d[a * 4 + 1] - d[b * 4 + 1], d[a * 4 + 2] - d[b * 4 + 2])
  const isBg = new Uint8Array(w * h)
  const queue: number[] = []
  const seed = (i: number) => {
    if (!isBg[i] && (distBg(i) < 14 || d[i * 4 + 3] < 20)) {
      isBg[i] = 1
      queue.push(i)
    }
  }
  for (let x = 0; x < w; x++) { seed(x); seed((h - 1) * w + x) }
  for (let y = 0; y < h; y++) { seed(y * w); seed(y * w + w - 1) }
  for (let q = 0; q < queue.length; q++) {
    const i = queue[q]
    const x = i % w, y = (i - x) / w
    const nb = [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, y > 0 ? i - w : -1, y < h - 1 ? i + w : -1]
    for (const n of nb) {
      if (n < 0 || isBg[n]) continue
      if (d[n * 4 + 3] < 20 || (distBg(n) < 14 && step(i, n) < 10)) {
        isBg[n] = 1
        queue.push(n)
      }
    }
  }
  const out = new Float32Array(w * h)
  for (let i = 0; i < w * h; i++) out[i] = isBg[i] ? 0 : d[i * 4 + 3] / 255
  return out
}

const cache = new Map<string, Promise<ShirtCut>>()

export function getShirtCut(src: string): Promise<ShirtCut> {
  let p = cache.get(src)
  if (!p) {
    p = cutShirt(src)
    p.catch(() => cache.delete(src))
    cache.set(src, p)
  }
  return p
}

async function cutShirt(src: string): Promise<ShirtCut> {
  const img = await loadImage(src)
  const k = Math.min(1, MAX / Math.max(img.naturalWidth, img.naturalHeight))
  const w = Math.max(1, Math.round(img.naturalWidth * k))
  const h = Math.max(1, Math.round(img.naturalHeight * k))
  const work = document.createElement('canvas')
  work.width = w
  work.height = h
  const wx = work.getContext('2d', { willReadFrequently: true })
  if (!wx) throw new Error('canvas')
  wx.drawImage(img, 0, 0, w, h)
  const data = wx.getImageData(0, 0, w, h)
  const d = data.data

  // 1) หาว่าพิกเซลไหนเป็นเสื้อ
  let alpha = await aiAlpha(work)
  const coverage = (a: Float32Array) => a.reduce((s, v) => s + (v > 0.5 ? 1 : 0), 0) / a.length
  if (alpha) {
    // ขยายช่วงให้ขอบคม
    for (let i = 0; i < alpha.length; i++) alpha[i] = Math.min(1, Math.max(0, (alpha[i] - 0.35) / 0.3))
  }
  if (!alpha || coverage(alpha) < 0.05) alpha = colorAlpha(d, w, h)

  // 2) กรอบตัวเสื้อ
  let x0 = w, x1 = -1, y0 = h, y1 = -1
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++)
      if (alpha[y * w + x] > 0.5) {
        if (x < x0) x0 = x
        if (x > x1) x1 = x
        if (y < y0) y0 = y
        if (y > y1) y1 = y
      }
  if (x1 < 0) {
    // หาไม่เจอเลย → ใช้ทั้งรูป
    x0 = 0; y0 = 0; x1 = w - 1; y1 = h - 1
    alpha.fill(1)
  }

  // 2.1) ตัดกางเกงในรูปทิ้ง (เช่น ชุดบอลที่กางเกงสีเดียวกับเสื้อ AI จะเห็นเป็นเสื้อผ้าชิ้นเดียว)
  // ถ้ามีคนในรูป: หาชายเสื้อ = เส้นขอบแนวนอนที่ชัดที่สุด ช่วงใต้สะโพกเล็กน้อย (รอยต่อเสื้อ/กางเกงมักมีเงา)
  const line = await bodyLine(work)
  if (line) {
    const T = line.hipY - line.shoulderY // ความยาวลำตัว (ไหล่→สะโพก)
    const lum = (i: number) => 0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2]
    const from = Math.max(y0 + 1, Math.round(line.hipY - T * 0.05))
    const to = Math.min(y1 - 3, Math.round(line.hipY + T * 0.4))
    let bestY = -1, best = 0
    for (let y = from; y <= to; y++) {
      let sum = 0, n = 0
      for (let x = x0; x <= x1; x++) {
        const a = y * w + x, b = (y + 2) * w + x
        if (alpha[a] > 0.5 && alpha[b] > 0.5) {
          sum += Math.abs(lum(a) - lum(b))
          n++
        }
      }
      // ต้องเป็นขอบที่กว้างพอ (อย่างน้อย 1/4 ของความกว้างเสื้อ) ไม่ใช่โลโก้เล็ก ๆ
      if (n > (x1 - x0) * 0.25 && sum / n > best) {
        best = sum / n
        bestY = y + 1
      }
    }
    // ขอบไม่ชัด → ใช้ตำแหน่งชายเสื้อทั่วไป (ใต้สะโพก ~22% ของความยาวลำตัว)
    const hem = best >= 10 ? bestY : Math.round(line.hipY + T * 0.22)
    if (hem > y0 && hem < y1) {
      for (let y = hem; y < h; y++) for (let x = 0; x < w; x++) alpha[y * w + x] = 0
      y1 = hem - 1
    }
  }

  // 3) ใส่ความโปร่งใสลงในรูป
  for (let i = 0; i < w * h; i++) d[i * 4 + 3] = Math.round(d[i * 4 + 3] * alpha[i])
  wx.putImageData(data, 0, 0)

  // 4) วัดความกว้างลำตัว: ช่วง 45–70% ของความสูงเสื้อ (ใต้แขนเสื้อ) ใช้ค่ากลาง (median)
  const bh = y1 - y0 + 1
  const widths: number[] = []
  const centers: number[] = []
  for (let y = Math.round(y0 + bh * 0.45); y <= Math.round(y0 + bh * 0.7); y++) {
    let l = -1, r = -1
    for (let x = x0; x <= x1; x++) if (alpha[y * w + x] > 0.5) { l = x; break }
    for (let x = x1; x >= x0; x--) if (alpha[y * w + x] > 0.5) { r = x; break }
    if (l >= 0 && r > l) {
      widths.push(r - l)
      centers.push((l + r) / 2)
    }
  }
  const median = (a: number[], fallback: number) => {
    if (!a.length) return fallback
    const s = [...a].sort((p, q) => p - q)
    return s[Math.floor(s.length / 2)]
  }
  const torsoW = Math.max(8, median(widths, (x1 - x0) * 0.7))
  const cx = median(centers, (x0 + x1) / 2) - x0

  // 5) สีหลักของเสื้อ: ค่ากลางของสีแต่ละช่อง (R,G,B) ในตัวเสื้อ
  const rs: number[] = [], gs: number[] = [], bs: number[] = []
  for (let y = y0; y <= y1; y += 2)
    for (let x = x0; x <= x1; x += 2) {
      const i = y * w + x
      if (alpha[i] > 0.8) {
        rs.push(d[i * 4]); gs.push(d[i * 4 + 1]); bs.push(d[i * 4 + 2])
      }
    }
  const main = [median(rs, 200), median(gs, 200), median(bs, 200)]
  const bg = `rgb(${main[0]},${main[1]},${main[2]})`

  // 5.1) ตัดชายล่างที่ไม่ใช่เสื้อ (เช่น กางเกงยีนส์ติดมาในรูป):
  // ไล่จากล่างขึ้นบน แถวไหนมีสีเสื้อหลักน้อยกว่า 25% → ไม่ใช่ตัวเสื้อ ตัดทิ้ง
  const nearMain = (i: number) =>
    Math.hypot(d[i * 4] - main[0], d[i * 4 + 1] - main[1], d[i * 4 + 2] - main[2]) < 70
  for (let y = y1; y > y0 + bh * 0.6; y--) {
    let total = 0, hit = 0
    for (let x = x0; x <= x1; x++) {
      const i = y * w + x
      if (alpha[i] > 0.5) {
        total++
        if (nearMain(i)) hit++
      }
    }
    if (total > 0 && hit / total >= 0.25) break
    y1 = y - 1
  }
  const cutH = y1 - y0 + 1

  // 5.2) หาคอเสื้อ: ขอบบนของเสื้อที่ข้างคอ (ห่างแกนกลาง 12% ของลำตัวทั้งซ้าย/ขวา)
  // ไหล่เสื้อมักสูงกว่าคอเสื้อ ถ้าวางขอบบนรูปไว้ที่คอหุ่น คอเสื้อจะตกลงไปต่ำกว่าคอ
  const firstRow = (x: number) => {
    x = Math.round(Math.min(x1, Math.max(x0, x)))
    for (let y = y0; y < y0 + cutH * 0.35; y++) if (alpha[y * w + x] > 0.5) return y - y0
    return 0
  }
  const neckY = (firstRow(x0 + cx - torsoW * 0.12) + firstRow(x0 + cx + torsoW * 0.12)) / 2

  // 5.3) สีปกคอ: ดูแถบใต้คอเสื้อ (กว้าง ±25% ลำตัว สูง 8% ของเสื้อ)
  // ถ้ามีสีที่ต่างจากสีเสื้อมากพอ (≥ 20%) → ปกสีนั้น ไม่งั้นปกสีเดียวกับเสื้อ
  const cr: number[] = [], cg: number[] = [], cb: number[] = []
  let seen = 0
  for (let y = y0 + Math.round(neckY); y < y0 + neckY + cutH * 0.08; y++)
    for (let x = Math.round(x0 + cx - torsoW * 0.25); x <= x0 + cx + torsoW * 0.25; x++) {
      if (x < x0 || x > x1) continue
      const i = y * w + x
      if (alpha[i] <= 0.8) continue
      seen++
      const r = d[i * 4], g = d[i * 4 + 1], bl = d[i * 4 + 2]
      // ไม่นับสีผิว (คอคนในรูปที่ AI ตัดติดมา)
      const skin = r > 95 && g > 40 && bl > 20 && r > g && r > bl && r - g > 15 && r - Math.min(g, bl) > 15 && r - bl < 140
      if (!nearMain(i) && !skin) {
        cr.push(d[i * 4]); cg.push(d[i * 4 + 1]); cb.push(d[i * 4 + 2])
      }
    }
  const collar = seen && cr.length / seen >= 0.2 ? `rgb(${median(cr, 0)},${median(cg, 0)},${median(cb, 0)})` : bg

  // 6) ครอปให้เหลือเฉพาะตัวเสื้อ
  const canvas = document.createElement('canvas')
  canvas.width = x1 - x0 + 1
  canvas.height = cutH
  canvas.getContext('2d')?.drawImage(work, x0, y0, canvas.width, cutH, 0, 0, canvas.width, cutH)
  return { canvas, bg, torsoW, cx, neckY, collar }
}

/**
 * รูปเสื้อวางบนพื้นสีเสื้อ ในผืนจัตุรัส (ใช้กับหุ่น 3 มิติ)
 * วางชิดขอบบน (คอเสื้อ) และกลางแนวนอน
 */
export function shirtOnSquare(cut: ShirtCut, size = 512): HTMLCanvasElement {
  const c = document.createElement('canvas')
  c.width = size
  c.height = size
  const x = c.getContext('2d')
  if (!x) return c
  x.fillStyle = cut.bg
  x.fillRect(0, 0, size, size)
  const k = Math.min(size / cut.canvas.width, size / cut.canvas.height)
  const w = cut.canvas.width * k
  const h = cut.canvas.height * k
  x.drawImage(cut.canvas, (size - w) / 2, 0, w, h)
  return c
}
