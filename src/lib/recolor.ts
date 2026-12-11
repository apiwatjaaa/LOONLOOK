import type { Fabric } from './fabric'

// "ย้อมลายบนเสื้อจริง" — ใช้ร่วมกันทั้งโหมดสด และโหมดถ่ายรูปแล้วแต่ง
// ขั้นตอน: ปูผืนผ้าที่ออกแบบ → ตัดให้อยู่ในเสื้อผ้า (mask จาก AI) → ใส่แสงเงา/รอยยับของเสื้อจริง

export type Landmark = { x: number; y: number; visibility?: number }

export type RecolorBuffers = {
  fitted: HTMLCanvasElement
  base: HTMLCanvasElement
  lit: HTMLCanvasElement
  shade: HTMLCanvasElement
  soft: HTMLCanvasElement
  probe: HTMLCanvasElement // ภาพย่อ ใช้หาเส้นเอวจริง (รอยต่อเสื้อ/กางเกง)
  waist?: { yR: number; yL: number; belt: number; miss: number } // เส้นเอวจริงเฟรมก่อน (กันสั่น/กันกระพริบ)
}

export function makeBuffers(): RecolorBuffers {
  const mk = () => document.createElement('canvas')
  return { fitted: mk(), base: mk(), lit: mk(), shade: mk(), soft: mk(), probe: mk() }
}

type WaistLine = { yR: number; yL: number; belt: number } // y ที่สะโพกขวา/ซ้าย + ความสูงเข็มขัด (สัดส่วนภาพ)

/**
 * หาเส้นเอวจริงจากภาพกล้อง: รอยต่อระหว่างเสื้อจริงกับกางเกงจริง (เช่น เสื้อขาวเหน็บในกางเกงดำ)
 * 1) ย่อภาพ → ดูความสว่างเฉลี่ยแต่ละแถวกลางลำตัว แถวที่สว่าง/มืดเปลี่ยนแรงสุด = เอว
 * 2) แบ่งความกว้างสะโพกเป็น 6 ช่อง หาขอบเดียวกันในแต่ละช่อง → ลากเส้นตรงผ่าน (ได้ความเอียงจริง)
 * 3) ใต้เส้นเอว ถ้ามีขอบที่สองใกล้ ๆ (เข็มขัด → กางเกง) → เก็บความสูงเข็มขัดไว้ ไม่ย้อมทับ
 * คืนค่า null ถ้าไม่ชัด (เสื้อกับกางเกงสีใกล้กัน)
 */
function realWaistLine(src: CanvasImageSource, w: number, h: number, lm: Landmark[], buf: RecolorBuffers): WaistLine | null {
  const pw = 128
  const ph = Math.max(8, Math.round((h / w) * pw))
  const c = buf.probe
  if (c.width !== pw) c.width = pw
  if (c.height !== ph) c.height = ph
  const x = c.getContext('2d', { willReadFrequently: true })
  if (!x) return null
  x.drawImage(src, 0, 0, pw, ph)
  const d = x.getImageData(0, 0, pw, ph).data
  const hR = lm[24], hL = lm[23], sR = lm[12], sL = lm[11]
  const hipY = (hR.y + hL.y) / 2
  const T = hipY - (sR.y + sL.y) / 2 // ความยาวลำตัว (สัดส่วนภาพ)
  if (T <= 0) return null
  const lum = (xx: number, y: number) => {
    const i = (y * pw + xx) * 4
    return d[i] * 0.299 + d[i + 1] * 0.587 + d[i + 2] * 0.114
  }
  // ความสว่างเฉลี่ยของแถว y ในช่วงคอลัมน์ x0..x1
  const rowMean = (y: number, x0: number, x1: number) => {
    let sum = 0
    for (let xx = x0; xx <= x1; xx++) sum += lum(xx, y)
    return sum / (x1 - x0 + 1)
  }
  // หาขอบแนวนอนที่แรงสุดในช่วง y0..y1 (sign: +1 สว่าง→มืด, -1 มืด→สว่าง, 0 ไม่สน)
  const edge = (x0: number, x1: number, y0: number, y1: number, sign = 0) => {
    y0 = Math.max(2, y0)
    y1 = Math.min(ph - 3, y1)
    const m: number[] = []
    for (let y = y0 - 2; y <= y1 + 2; y++) m[y] = rowMean(y, x0, x1)
    let best = 0, bestY = -1, bestS = 0
    for (let y = y0; y <= y1; y++) {
      const diff = (m[y - 1] + m[y - 2]) / 2 - (m[y + 1] + m[y + 2]) / 2
      if (sign && Math.sign(diff) !== sign) continue
      if (Math.abs(diff) > best) { best = Math.abs(diff); bestY = y; bestS = Math.sign(diff) }
    }
    return { y: bestY, strength: best, sign: bestS }
  }
  const xa = Math.min(hR.x, hL.x), xb = Math.max(hR.x, hL.x)
  const span = xb - xa
  if (span * pw < 6) return null
  // 1) ขอบหลัก: กลางลำตัว 60% (เลี่ยงแขน/มือที่อยู่ข้างตัว)
  const g = edge(
    Math.floor((xa + span * 0.2) * pw), Math.ceil((xb - span * 0.2) * pw),
    Math.floor((hipY - T * 0.28) * ph), Math.ceil((hipY + T * 0.25) * ph),
  )
  if (g.strength < 35 || g.y < 0) return null
  // 2) ขอบเดียวกันในแต่ละช่อง (ใกล้ขอบหลัก ±7% ลำตัว ทิศสว่าง/มืดเดียวกัน)
  const pts: { x: number; y: number }[] = []
  const win = Math.max(2, Math.round(T * 0.07 * ph))
  for (let k = 0; k < 6; k++) {
    const bx0 = Math.floor((xa + (span * k) / 6) * pw)
    const bx1 = Math.max(bx0, Math.ceil((xa + (span * (k + 1)) / 6) * pw) - 1)
    const e = edge(bx0, bx1, g.y - win, g.y + win, g.sign)
    if (e.y >= 0 && e.strength > 25) pts.push({ x: (bx0 + bx1 + 1) / 2 / pw, y: (e.y + 0.5) / ph })
  }
  let slope = 0
  let cy = (g.y + 0.5) / ph
  let cx = (xa + xb) / 2
  if (pts.length >= 3) {
    // ลากเส้นตรงที่ใกล้จุดทั้งหมดที่สุด (least squares)
    const mx = pts.reduce((a, p) => a + p.x, 0) / pts.length
    const my = pts.reduce((a, p) => a + p.y, 0) / pts.length
    let num = 0, den = 0
    for (const p of pts) { num += (p.x - mx) * (p.y - my); den += (p.x - mx) ** 2 }
    // ความเอียงในหน่วยสัดส่วนภาพ จำกัดไม่ให้เอียงเกิน ~19° (0.35 ในหน่วยพิกเซล)
    const lim = (0.35 * w) / h
    slope = den > 0 ? Math.max(-lim, Math.min(lim, num / den)) : 0
    cx = mx
    cy = my
  }
  const yAt = (px: number) => cy + (px - cx) * slope
  // 3) เข็มขัด: ขอบที่สอง (ทิศตรงข้ามหรือเดียวกัน) ใต้เส้นเอวไม่เกิน 9% ลำตัว
  const below = edge(
    Math.floor((xa + span * 0.25) * pw), Math.ceil((xb - span * 0.25) * pw),
    g.y + 3, g.y + Math.max(4, Math.round(T * 0.09 * ph)),
  )
  // ขอบที่สองต้องห่างจากขอบแรกพอ (ไม่ใช่แค่ขอบเบลอของรอยต่อเดิม) และแถบตรงกลางต้องสีต่างจากกางเกงจริง ๆ
  let belt = 0
  if (below.y >= g.y + 3 && below.strength > 22) {
    const bx0 = Math.floor((xa + span * 0.25) * pw), bx1 = Math.ceil((xb - span * 0.25) * pw)
    const band = rowMean(Math.round((g.y + below.y) / 2), bx0, bx1)
    const pants = rowMean(Math.min(ph - 1, below.y + 3), bx0, bx1)
    if (Math.abs(band - pants) > 20) belt = (below.y - g.y) / ph
  }
  return { yR: yAt(hR.x), yL: yAt(hL.x), belt }
}

/**
 * แยกกางเกงเป็น 2 ขา: ใต้เป้า ลบผ้าในช่องระหว่างขา (นอกแนวขาซ้าย/ขวาที่ลากจากสะโพก→เข่า→ข้อเท้า)
 * และวาดรอยตะเข็บด้านในขาจาง ๆ ให้เห็นว่าเป็นกางเกง ไม่ใช่ผ้าแผ่นเดียว
 */
function carveLegs(
  ctx: CanvasRenderingContext2D,
  lm: Landmark[],
  w: number,
  h: number,
  waist: [{ x: number; y: number }, { x: number; y: number }] | null,
) {
  const vis = (i: number) => (lm[i].visibility ?? 1) > 0.5
  if (!vis(23) || !vis(24) || !vis(25) || !vis(26)) return
  const p = (i: number) => ({ x: lm[i].x * w, y: lm[i].y * h })
  const hR = p(24), hL = p(23), kR = p(26), kL = p(25)
  const hipW = Math.hypot(hL.x - hR.x, hL.y - hR.y)
  if (hipW < 4) return
  const sMid = { x: (lm[11].x + lm[12].x) / 2 * w, y: (lm[11].y + lm[12].y) / 2 * h }
  const hMid = { x: (hR.x + hL.x) / 2, y: (hR.y + hL.y) / 2 }
  const torso = Math.hypot(hMid.x - sMid.x, hMid.y - sMid.y)
  // ปลายขา: ข้อเท้า (ถ้าเห็น) ไม่งั้นต่อจากเข่าลงไปถึงขอบภาพ
  const end = (k: { x: number; y: number }, hip: { x: number; y: number }, ai: number) =>
    vis(ai) ? p(ai) : { x: k.x + (k.x - hip.x) * 3, y: k.y + (k.y - hip.y) * 3 }
  const aR = end(kR, hR, 28), aL = end(kL, hL, 27)
  // ด้านในของแต่ละขา: เลื่อนจากแนวกลางขาเข้าหาอีกขา ครึ่งหนึ่งของความกว้างขากางเกง
  const dir = Math.sign(hL.x - hR.x) || 1 // ขาซ้ายอยู่ทางไหนของภาพ
  const halfKnee = hipW * 0.4, halfAnkle = hipW * 0.36
  const inR = [{ x: kR.x + dir * halfKnee, y: kR.y }, { x: aR.x + dir * halfAnkle, y: aR.y }]
  const inL = [{ x: kL.x - dir * halfKnee, y: kL.y }, { x: aL.x - dir * halfAnkle, y: aL.y }]
  // เป้ากางเกง: ใต้สะโพกราว 18% ของความยาวลำตัว (และต่ำกว่าเส้นเอวเสมอ)
  const waistY = waist ? (waist[0].y + waist[1].y) / 2 : hMid.y
  const crotch = { x: hMid.x, y: Math.max(hMid.y + torso * 0.18, waistY + torso * 0.12) }
  // ขายืนชิดกัน (ด้านในขาซ้อนกัน) → ไม่มีช่อง ไม่ต้องลบ
  const gapK = (inL[0].x - inR[0].x) * dir
  const gapA = (inL[1].x - inR[1].x) * dir
  ctx.save()
  if (gapK > 2 || gapA > 2) {
    ctx.globalCompositeOperation = 'destination-out'
    ctx.beginPath()
    ctx.moveTo(crotch.x, crotch.y)
    ctx.lineTo(inR[0].x, inR[0].y)
    ctx.lineTo(inR[1].x, inR[1].y)
    ctx.lineTo(inR[1].x, h + 10)
    ctx.lineTo(inL[1].x, h + 10)
    ctx.lineTo(inL[1].x, inL[1].y)
    ctx.lineTo(inL[0].x, inL[0].y)
    ctx.closePath()
    ctx.fill()
  }
  // รอยตะเข็บด้านในขา: เส้นมืดจาง ๆ จากเป้าลงไปตามกลางระหว่างขา (วาดเฉพาะบนผ้าที่มีอยู่)
  ctx.globalCompositeOperation = 'source-atop'
  ctx.strokeStyle = 'rgba(0,0,0,0.28)'
  ctx.lineWidth = Math.max(1.5, hipW * 0.05)
  ctx.lineCap = 'round'
  ctx.filter = `blur(${Math.max(1, hipW * 0.03)}px)`
  ctx.beginPath()
  ctx.moveTo(crotch.x, crotch.y - torso * 0.06)
  ctx.lineTo(crotch.x, crotch.y)
  ctx.lineTo((inR[0].x + inL[0].x) / 2, (inR[0].y + inL[0].y) / 2)
  ctx.stroke()
  ctx.restore()
}

/** เห็นไหล่และสะโพกชัดไหม (ใช้ตัดสินว่าจะแบ่งลายบน/ล่าง) */
export function hipsVisible(lm?: Landmark[]) {
  const ok = (i: number) => !!lm && (lm[i].visibility ?? 1) > 0.6 && lm[i].y > 0 && lm[i].y < 1
  return ok(23) && ok(24) && ok(11) && ok(12)
}

type Opts = {
  src: CanvasImageSource // ภาพจริง (ขนาดเดียวกับที่จะแปะทับ)
  w: number // ความละเอียดที่ใช้คำนวณ
  h: number
  mask: CanvasImageSource // ภาพขาว-โปร่งใส ตำแหน่งเสื้อผ้า (ขนาดใดก็ได้ จะยืดให้เต็ม)
  top: Fabric | null
  bottom: Fabric | null
  lm?: Landmark[]
  gapY: number | null // เส้นแบ่งเสื้อ/กางเกงที่หาได้ (สัดส่วนความสูง) หรือ null
  buf: RecolorBuffers
  strength?: number // ความแรงของรอยยับจากเสื้อจริง
  mirror?: boolean // ภาพจะถูกกลับด้านตอนแสดง → กลับรูปสกรีนไว้ก่อน ให้อ่านออกตรง
}

/**
 * ตำแหน่งรูปเสื้อทั้งตัวบนตัวคน (ใช้ทั้งตอนวาด และตอนหาเส้นแบ่งเสื้อ/กางเกง)
 * ลำตัวเสื้อ (ใต้แขน) กว้าง ≈ 1.05 เท่าระยะข้อต่อไหล่ · คอเสื้ออยู่เหนือแนวไหล่ 0.28 เท่าระยะไหล่
 */
function shirtPlace(lm: Landmark[], w: number, h: number, shirt: NonNullable<Fabric['shirt']>) {
  const sR = { x: lm[12].x * w, y: lm[12].y * h }
  const sL = { x: lm[11].x * w, y: lm[11].y * h }
  const shoulder = Math.hypot(sL.x - sR.x, sL.y - sR.y)
  const k = ((shoulder * 1.05) / shirt.cut.torsoW) * shirt.scale
  const angle = Math.atan2(sL.y - sR.y, sL.x - sR.x)
  const x = (sR.x + sL.x) / 2
  const y = (sR.y + sL.y) / 2
  const top = -shoulder * 0.28
  // ชายเสื้อ (ในภาพ) = จุดกลางไหล่ + (คอเสื้อ + ความยาวรูปเสื้อ) ตามแนวลำตัวที่เอียง
  // (×0.97 = ขึ้นมานิดนึง ให้กางเกงทับขอบล่างรูปที่มักมีเศษกางเกงในรูปต้นฉบับติดมา)
  const len = top + shirt.cut.canvas.height * k * 0.97
  return { x, y, angle, k, top, hemY: y + len * Math.cos(angle) }
}

// ผืนผ้าใบช่วยคำนวณ "เสื้อผ้าของคนที่ลองสวม" (ใช้ซ้ำทุกเฟรม)
const personCanvas = new WeakMap<RecolorBuffers, HTMLCanvasElement>()

/**
 * เก็บเฉพาะเสื้อผ้าของคนที่ลองสวม (AI แยกเสื้อผ้าเห็นเสื้อผ้าของทุกคนในภาพ)
 * 1) กรอบรอบจุดข้อต่อของคนนี้ (ขยายออกนิดหน่อยให้รวมแขนเสื้อ)
 * 2) ในกรอบนั้น เก็บเฉพาะผ้าที่ "ต่อเนื่อง" กับกลางลำตัว/สะโพก/เข่า (ไล่เติมสีแบบ flood fill)
 *    → คนข้าง ๆ ที่ไม่ได้ติดตัวเรา จะไม่ถูกย้อม
 */
function personClothes(mask: CanvasImageSource, lm: Landmark[], buf: RecolorBuffers): HTMLCanvasElement | null {
  const S = 128 // คำนวณที่ความละเอียดต่ำ (เร็ว) แล้วค่อยยืดกลับ
  let c = personCanvas.get(buf)
  if (!c) {
    c = document.createElement('canvas')
    c.width = S
    c.height = S
    personCanvas.set(buf, c)
  }
  const x = c.getContext('2d', { willReadFrequently: true })
  if (!x) return null
  x.globalCompositeOperation = 'copy'
  x.drawImage(mask, 0, 0, S, S)
  x.globalCompositeOperation = 'source-over'
  const img = x.getImageData(0, 0, S, S)
  const d = img.data

  // กรอบรอบตัว (จุดข้อต่อที่มองเห็น) + ขอบเผื่อ 25% ของความกว้างไหล่
  const vis = lm.filter((p, i) => i >= 11 && (p.visibility ?? 1) > 0.5 && p.x > -0.1 && p.x < 1.1)
  if (vis.length < 4) return null
  const shoulder = Math.hypot(lm[11].x - lm[12].x, lm[11].y - lm[12].y)
  const pad = shoulder * 0.25
  const bx0 = Math.floor((Math.min(...vis.map((p) => p.x)) - pad) * S)
  const bx1 = Math.ceil((Math.max(...vis.map((p) => p.x)) + pad) * S)
  const by0 = Math.floor((Math.min(lm[11].y, lm[12].y) - shoulder * 0.45) * S)
  const by1 = S - 1 // ลงไปถึงล่างสุดของภาพ (กางเกงขายาวที่ข้อเท้ามองไม่ชัด จะได้ไม่โดนตัด)

  // flood fill จากจุดบนตัว: กลางอก, กลางสะโพก, เข่า
  const keep = new Uint8Array(S * S)
  const on = (px: number, py: number) =>
    px >= bx0 && px <= bx1 && py >= by0 && py <= by1 && px >= 0 && py >= 0 && px < S && py < S && d[(py * S + px) * 4 + 3] > 90
  const mid = (a: Landmark, b: Landmark) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 })
  const seeds = [mid(lm[11], lm[12]), mid(lm[23], lm[24]), lm[25], lm[26]]
  const chest = mid(mid(lm[11], lm[12]), mid(lm[23], lm[24]))
  seeds.push(chest)
  const stack: number[] = []
  for (const s of seeds) {
    const px = Math.round(s.x * S), py = Math.round(s.y * S)
    if (on(px, py) && !keep[py * S + px]) {
      keep[py * S + px] = 1
      stack.push(py * S + px)
    }
  }
  if (!stack.length) return null // ไม่เจอผ้าที่ตัวเลย → ไม่ตัด (ใช้แบบเดิม)
  while (stack.length) {
    const i = stack.pop()!
    const px = i % S, py = (i - px) / S
    for (const [nx, ny] of [[px + 1, py], [px - 1, py], [px, py + 1], [px, py - 1]]) {
      if (on(nx, ny) && !keep[ny * S + nx]) {
        keep[ny * S + nx] = 1
        stack.push(ny * S + nx)
      }
    }
  }
  // ผลลัพธ์: ขาว = เสื้อผ้าของคนนี้ (ขยายขอบ 1 ช่อง กันขอบแหว่งตอนยืดภาพ)
  for (let py = 0; py < S; py++)
    for (let px = 0; px < S; px++) {
      let k = keep[py * S + px]
      if (!k)
        for (const [nx, ny] of [[px + 1, py], [px - 1, py], [px, py + 1], [px, py - 1]])
          if (nx >= 0 && ny >= 0 && nx < S && ny < S && keep[ny * S + nx]) k = 1
      const j = (py * S + px) * 4
      d[j] = d[j + 1] = d[j + 2] = 255
      d[j + 3] = k ? 255 : 0
    }
  x.putImageData(img, 0, 0)
  return c
}

/** คืน canvas ลายผ้าที่ย้อมแล้ว (โปร่งใสนอกเสื้อผ้า) ขนาด w×h */
export function paintRecolor({ src, w, h, mask, top, bottom, lm, gapY, buf, strength = 0.9, mirror = false }: Opts) {
  const prep = (c: HTMLCanvasElement) => {
    if (c.width !== w) c.width = w
    if (c.height !== h) c.height = h
    const x = c.getContext('2d')
    if (!x) throw new Error('canvas')
    x.setTransform(1, 0, 0, 1, 0, 0)
    x.globalCompositeOperation = 'source-over'
    x.globalAlpha = 1
    x.imageSmoothingEnabled = true
    x.imageSmoothingQuality = 'high'
    x.clearRect(0, 0, w, h)
    return x
  }
  const fctx = prep(buf.fitted)
  const bctx = prep(buf.base)
  const lctx = prep(buf.lit)
  const sctx = prep(buf.shade)

  // ขนาดลาย: ราว 4 ช่องลายต่อความกว้างไหล่ / เส้นเอว
  let unit = h * 0.05
  let center = { x: w / 2, y: h / 2 }
  let waist: [{ x: number; y: number }, { x: number; y: number }] | null = null
  let beltH = 0 // ความสูงเข็มขัดจริงใต้เส้นเอว (พิกเซล) — เว้นไว้ไม่ย้อม ให้เห็นเข็มขัดจริง
  let shirtHem: number | null = null // ชายเสื้อที่ต้องการ (พิกเซล, กลางลำตัว) — ยืดรูปเสื้อลงมาให้ถึงตรงนี้
  if (lm) {
    const p = (i: number) => ({ x: lm[i].x * w, y: lm[i].y * h })
    const sR = p(12), sL = p(11), hR = p(24), hL = p(23)
    unit = Math.hypot(sL.x - sR.x, sL.y - sR.y) / 4 || unit
    center = { x: (sR.x + sL.x) / 2, y: (sR.y + sL.y) / 2 }
    if (hipsVisible(lm)) {
      // รูปเสื้อทั้งตัว: ไม่ใช้ "ช่องว่างผ้า" (เข็มขัดหนังที่ AI ไม่นับเป็นเสื้อผ้าจะถูกมองเป็นช่องว่าง → ตัดเสื้อสั้นเกิน)
      if (gapY !== null && !top?.shirt) {
        // เจอช่องว่างผ้า (เช่น เสื้อครอป) → แบ่งตรงนั้น เอียงตามแนวสะโพก
        const dy = gapY * h - (hR.y + hL.y) / 2
        waist = [{ x: hR.x, y: hR.y + dy }, { x: hL.x, y: hL.y + dy }]
      } else {
        const torso = Math.hypot((hR.x + hL.x) / 2 - center.x, (hR.y + hL.y) / 2 - center.y)
        waist = [{ x: hR.x, y: hR.y - torso * 0.02 }, { x: hL.x, y: hL.y - torso * 0.02 }]
        // รูปเสื้อทั้งตัว (เช่น เสื้อบอล) ยาวเลยสะโพก → เลื่อนเส้นแบ่งลงไปที่ชายเสื้อในรูป
        // ไม่งั้นส่วนล่างของเสื้อจริงจะถูกย้อมเป็นกางเกง (เห็นเป็นแถบสีกางเกงที่ชายเสื้อ)
        // เห็นรอยต่อเสื้อจริง/กางเกงจริงชัด (เช่น เสื้อขาวเหน็บในกางเกงดำ) → แบ่งตรงนั้นเลย
        // ชายเสื้อใหม่จะตัดตรงเข็มขัดจริง ไม่ล้นลงมาทับกางเกง
        const found = realWaistLine(src, w, h, lm, buf)
        const prev = buf.waist
        let use: { yR: number; yL: number; belt: number } | null = null
        if (found) {
          // กันสั่น: ขยับจากค่าเดิมทีละน้อย (ถ้าค่าเดิมห่างไม่มาก)
          const near = prev && Math.abs(prev.yR - found.yR) < 0.05 && Math.abs(prev.yL - found.yL) < 0.05
          const k = near ? 0.3 : 1
          use = prev && near
            ? { yR: prev.yR + (found.yR - prev.yR) * k, yL: prev.yL + (found.yL - prev.yL) * k, belt: prev.belt + (found.belt - prev.belt) * k }
            : found
          buf.waist = { ...use, miss: 0 }
        } else if (prev && prev.miss < 20) {
          // หาไม่เจอแค่บางเฟรม (เช่น มือบัง) → ใช้เส้นเดิมไปก่อน ไม่กระพริบกลับไปตำแหน่งเดา
          prev.miss++
          use = prev
        } else buf.waist = undefined
        if (use) {
          waist = [{ x: hR.x, y: use.yR * h }, { x: hL.x, y: use.yL * h }]
          beltH = use.belt * h
        }
        if (top?.shirt) {
          // รูปเสื้อทั้งตัว (เช่น เสื้อบอล) ใส่แบบปล่อยชาย: เสื้อคลุมทับเอว/เข็มขัดจริง ยาวลงไปถึงชายเสื้อในรูป
          // ความยาวคิดจากตัวคนนั้นเอง (รูปเสื้อย่อ/ขยายตามความกว้างไหล่ คนตัวยาว/สั้นก็ได้ชายเสื้อพอดีตัว)
          // ...แต่ไม่เกินใต้สะโพก 12% ของความยาวลำตัว (กันรูปที่มีกางเกงสีเดียวกันติดมา)
          // ...และไม่สั้นกว่าเอวจริง (ไม่งั้นเสื้อจริงโผล่ใต้ชายเสื้อ)
          const hipY = (hR.y + hL.y) / 2
          const maxHem = hipY + (hipY - center.y) * 0.12
          const realMid = (waist[0].y + waist[1].y) / 2
          let hem = Math.min(shirtPlace(lm, w, h, top.shirt).hemY, maxHem)
          if (use) hem = Math.max(hem, realMid + beltH) // ปิดเข็มขัดจริงด้วย
          else hem = Math.max(hem, realMid)
          shirtHem = hem
          const dy = hem - realMid
          waist = [{ x: waist[0].x, y: waist[0].y + dy }, { x: waist[1].x, y: waist[1].y + dy }]
          beltH = 0 // เสื้อปล่อยชายคลุมเข็มขัด → ไม่ต้องเว้นแถบเข็มขัด
        }
      }
    }
  }

  // ลายเดียว: หาจุดกลาง + มุมเอียงของชิ้นนั้นจากข้อต่อ (ท่อนบน = ไหล่→สะโพก, ท่อนล่าง = สะโพก→เข่า)
  const printPlace = (part: 'top' | 'bottom') => {
    const fallback = { x: center.x, y: center.y + unit * 3, angle: 0, size: unit * 4.4 }
    if (!lm) return { x: w / 2, y: h / 2, angle: 0, size: Math.min(w, h) * 0.5 }
    const p = (i: number) => ({ x: lm[i].x * w, y: lm[i].y * h })
    const mid = (a: { x: number; y: number }, b: { x: number; y: number }) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 })
    const sR = p(12), sL = p(11), hR = p(24), hL = p(23)
    const shoulderW = unit * 4
    if (part === 'top') {
      if (!hipsVisible(lm)) return { ...fallback, angle: Math.atan2(sL.y - sR.y, sL.x - sR.x) }
      // กลางลำตัว (ค่อนไปทางอก) เอียงตามแนวไหล่
      const s = mid(sR, sL), hp = mid(hR, hL)
      return { x: s.x + (hp.x - s.x) * 0.45, y: s.y + (hp.y - s.y) * 0.45, angle: Math.atan2(sL.y - sR.y, sL.x - sR.x), size: shoulderW * 1.1 }
    }
    const hp = mid(hR, hL)
    const kneeOk = (lm[25].visibility ?? 1) > 0.5 && (lm[26].visibility ?? 1) > 0.5
    const k = kneeOk ? mid(p(26), p(25)) : { x: hp.x, y: hp.y + shoulderW }
    return { x: hp.x + (k.x - hp.x) * 0.45, y: hp.y + (k.y - hp.y) * 0.45, angle: Math.atan2(hL.y - hR.y, hL.x - hR.x), size: shoulderW * 1.1 }
  }

  const fill = (fab: Fabric, part: 'top' | 'bottom') => {
    if (fab.shirt && lm) {
      // รูปเสื้อทั้งตัว: ลำตัวเสื้อ (ใต้แขน) กว้าง ≈ 1.05 เท่าระยะข้อต่อไหล่ คอเสื้ออยู่เหนือไหล่เล็กน้อย
      const { cut } = fab.shirt
      // กล้องจริงทำให้สีอ่อนดูซีด → เพิ่มความสดและความคมของรูปเสื้อเล็กน้อย (ทั้งพื้นและรูป ให้สีเข้ากัน)
      fctx.filter = 'saturate(1.4) contrast(1.1)'
      fctx.fillStyle = cut.bg
      fctx.fillRect(0, 0, w, h)
      const at = shirtPlace(lm, w, h, fab.shirt)
      const k = at.k
      fctx.save()
      fctx.translate(at.x, at.y)
      fctx.rotate(at.angle)
      // กล้องหน้าแสดงแบบกระจก → กลับรูปไว้ก่อน ตัวหนังสือบนเสื้อจะอ่านออกตรง
      // (ภาพที่ไม่กลับ: ไหล่ซ้ายคนอยู่ขวาภาพ = มองหน้าคนตรง ๆ จึงวางรูปเสื้อตามปกติ)
      if (mirror) fctx.scale(-1, 1)
      const W = cut.canvas.width, H = cut.canvas.height
      const x0 = -cut.cx * k
      // ความยาวรูปที่ต้องการ: ให้ชายเสื้อในรูปลงมาถึงชายเสื้อจริง/ขอบกางเกง (คนตัวยาว/กล้องมุมต่ำ รูปจะสั้นเกิน
      // แล้วเห็นเป็นก้อนสีพื้นเรียบ ๆ คั่นระหว่างรูปกับกางเกง)
      const want = shirtHem !== null ? ((shirtHem - at.y) / Math.max(0.5, Math.cos(at.angle)) - at.top) / 0.97 : 0
      if (want > H * k * 1.01) {
        // ยืดเฉพาะครึ่งล่างของรูป (ช่วงท้อง→ชายเสื้อ) — ครึ่งบนที่มีโลโก้/ปก/ตราสโมสรคงสัดส่วนเดิม ไม่เบี้ยว
        const sy = Math.round(H * 0.5)
        const topH = sy * k
        const botH = Math.min(want - topH, (H - sy) * k * 1.8)
        fctx.drawImage(cut.canvas, 0, 0, W, sy, x0, at.top, W * k, topH + 1)
        fctx.drawImage(cut.canvas, 0, sy, W, H - sy, x0, at.top + topH, W * k, botH)
      } else {
        fctx.drawImage(cut.canvas, x0, at.top, W * k, H * k)
      }
      fctx.restore()
      fctx.filter = 'none'
      return
    }
    if (fab.single) {
      // พื้นผ้าสีเดียวกับขอบรูป แล้ววางรูปเดียวกลางชิ้น (ไม่ปูซ้ำ)
      fctx.fillStyle = fab.single.bg
      fctx.fillRect(0, 0, w, h)
      const at = printPlace(part)
      const size = at.size * fab.single.scale
      fctx.save()
      fctx.translate(at.x, at.y)
      fctx.rotate(at.angle + (fab.rotation * Math.PI) / 180)
      if (mirror) fctx.scale(-1, 1)
      fctx.drawImage(fab.canvas, -size / 2, -size / 2, size, size)
      fctx.restore()
      return
    }
    const pat = fctx.createPattern(fab.canvas, 'repeat')
    if (!pat) return
    pat.setTransform(new DOMMatrix().translate(center.x, center.y).rotate(fab.rotation).scale(unit / 64))
    fctx.fillStyle = pat
    fctx.fillRect(0, 0, w, h)
  }
  if (top) fill(top, 'top')
  if (bottom && waist) {
    const [a, b] = waist
    const slope = (b.y - a.y) / (b.x - a.x || 1)
    const yAt = (x: number) => a.y + (x - a.x) * slope
    fctx.save()
    fctx.beginPath()
    fctx.moveTo(0, yAt(0))
    fctx.lineTo(w, yAt(w))
    fctx.lineTo(w, h)
    fctx.lineTo(0, h)
    fctx.closePath()
    fctx.clip()
    fill(bottom, 'bottom')
    fctx.restore()
  } else if (bottom && !top) fill(bottom, 'bottom')

  // เก็บผืนผ้าก่อนตัดตาม mask ไว้ชั่วคราว (ใช้เติมเสื้อทับเข็มขัดด้านล่าง) — canvas shade ยังว่างอยู่ตอนนี้
  if (top?.shirt) sctx.drawImage(buf.fitted, 0, 0)
  // ตัดให้อยู่เฉพาะเสื้อผ้า
  fctx.globalCompositeOperation = 'destination-in'
  fctx.drawImage(mask, 0, 0, w, h)
  // ...และเฉพาะเสื้อผ้าของคนที่ลองสวม (ไม่ย้อมคนข้าง ๆ)
  const mine = lm ? personClothes(mask, lm, buf) : null
  if (mine) fctx.drawImage(mine, 0, 0, w, h)
  // รูปเสื้อทั้งตัว: เสื้อปล่อยชายต้องคลุมเข็มขัดด้วย แต่ AI ไม่นับเข็มขัดเป็นเสื้อผ้า (ตรงนั้นจึงไม่ถูกย้อม เห็นเป็นเส้น)
  // → วาดเสื้อเติมแถบเหนือชายเสื้อ (12% ของลำตัว) ในความกว้างลำตัว ทับรูที่ mask เว้นไว้
  if (top?.shirt && lm && waist) {
    const p = (i: number) => ({ x: lm[i].x * w, y: lm[i].y * h })
    const hR = p(24), hL = p(23), sR = p(12), sL = p(11)
    const hipW = Math.hypot(hL.x - hR.x, hL.y - hR.y)
    const torso = Math.hypot((hR.x + hL.x - sR.x - sL.x) / 2, (hR.y + hL.y - sR.y - sL.y) / 2)
    const [a, b] = waist
    const ux = (b.x - a.x) / (Math.hypot(b.x - a.x, b.y - a.y) || 1)
    const uy = (b.y - a.y) / (Math.hypot(b.x - a.x, b.y - a.y) || 1)
    const out = hipW * 0.3 // ข้อต่อสะโพกอยู่ด้านในตัว → ขอบลำตัวอยู่เลยออกไปราว 30% ของระยะสะโพก
    const up = torso * 0.12
    const r0 = { x: a.x - ux * out, y: a.y - uy * out }
    const l0 = { x: b.x + ux * out, y: b.y + uy * out }
    fctx.save()
    fctx.beginPath()
    fctx.moveTo(r0.x, r0.y - up)
    fctx.lineTo(l0.x, l0.y - up)
    fctx.lineTo(l0.x, l0.y)
    fctx.lineTo(r0.x, r0.y)
    fctx.closePath()
    fctx.clip()
    fctx.globalCompositeOperation = 'destination-over' // เติมเฉพาะรูที่ยังว่าง ไม่ทับของเดิม
    fctx.drawImage(buf.shade, 0, 0)
    fctx.restore()
  }
  // กางเกง: แยกเป็น 2 ขาตามข้อต่อ (AI มักเห็นช่องระหว่างขาเป็นผ้าผืนเดียว → ดูเป็นก้อนสี่เหลี่ยม)
  if (bottom && lm) carveLegs(fctx, lm, w, h, waist)
  // เงาใต้ชายเสื้อ: ผ้าเสื้อทับกางเกง → ใต้ชายเสื้อมืดลงนิด ๆ แล้วจางหาย (ดูเป็นผ้า 2 ชั้นจริง)
  if (top && bottom && waist) {
    const [a, b] = waist
    const my = (a.y + b.y) / 2
    const depth = unit * 0.9
    fctx.save()
    fctx.globalCompositeOperation = 'source-atop'
    // เอียงตามเส้นเอว: y = my + slope·(x − กลาง)
    const cx = (a.x + b.x) / 2
    fctx.translate(cx, my)
    fctx.transform(1, (b.y - a.y) / (b.x - a.x || 1), 0, 1, 0, 0)
    fctx.translate(-cx, 0)
    const g = fctx.createLinearGradient(0, 0, 0, depth)
    g.addColorStop(0, 'rgba(0,0,0,0.32)')
    g.addColorStop(1, 'rgba(0,0,0,0)')
    fctx.fillStyle = g
    fctx.fillRect(-w, 0, w * 3, depth)
    fctx.restore()
  }
  // เข็มขัดจริง: เว้นแถบใต้เส้นเอวไว้ไม่ย้อม → เห็นเข็มขัดจริงคาดระหว่างเสื้อกับกางเกง
  if (waist && beltH > 1) {
    const [a, b] = waist
    const slope = (b.y - a.y) / (b.x - a.x || 1)
    const yAt = (x: number) => a.y + (x - a.x) * slope
    fctx.globalCompositeOperation = 'destination-out'
    fctx.beginPath()
    fctx.moveTo(0, yAt(0))
    fctx.lineTo(w, yAt(w))
    fctx.lineTo(w, yAt(w) + beltH)
    fctx.lineTo(0, yAt(0) + beltH)
    fctx.closePath()
    fctx.fill()
  }
  fctx.globalCompositeOperation = 'source-over'

  sctx.clearRect(0, 0, w, h)
  // แสงเงา + รอยยับจากเสื้อจริง: ภาพขาวดำ แล้วหักแสงรวม (ภาพเบลอกลับสี) ออก
  sctx.drawImage(src, 0, 0, w, h)
  sctx.globalCompositeOperation = 'saturation'
  sctx.fillStyle = '#808080'
  sctx.fillRect(0, 0, w, h)
  sctx.globalCompositeOperation = 'source-over'
  const soft = buf.soft
  const tw = Math.max(8, Math.round(w / 24))
  const th = Math.max(8, Math.round(h / 24))
  if (soft.width !== tw) soft.width = tw
  if (soft.height !== th) soft.height = th
  const tctx = soft.getContext('2d')
  if (tctx) {
    tctx.globalCompositeOperation = 'source-over'
    tctx.drawImage(buf.shade, 0, 0, tw, th)
    tctx.globalCompositeOperation = 'difference'
    tctx.fillStyle = '#ffffff'
    tctx.fillRect(0, 0, tw, th)
    tctx.globalCompositeOperation = 'source-over'
  }
  bctx.drawImage(buf.fitted, 0, 0)
  if (top?.shirt) {
    // ตรงที่ AI ไม่มั่นใจว่าเป็นเสื้อ ผ้าจะโปร่ง เห็นเสื้อจริง (เช่น สีขาว) ทะลุ → สีจาง
    // วาดซ้ำทับตัวเองอีก 2 ครั้งให้ทึบขึ้น (ความทึบ 0.5 → 0.875)
    bctx.drawImage(buf.fitted, 0, 0)
    bctx.drawImage(buf.fitted, 0, 0)
  }
  lctx.drawImage(buf.base, 0, 0)
  // รูปเสื้อทั้งตัว: ลดแสงเงาจากเสื้อจริงลง (เสื้อจริงสีขาว/สว่างจะทำให้เสื้อสีอ่อนจางจนไม่ชัด)
  const shirtMode = !!top?.shirt
  lctx.globalCompositeOperation = 'soft-light'
  lctx.globalAlpha = shirtMode ? strength * 0.4 : strength
  lctx.drawImage(buf.shade, 0, 0)
  lctx.drawImage(soft, 0, 0, w, h)
  lctx.globalCompositeOperation = 'multiply'
  lctx.globalAlpha = shirtMode ? 0.12 : 0.2
  lctx.drawImage(buf.shade, 0, 0)
  lctx.globalAlpha = 1
  lctx.globalCompositeOperation = 'destination-in'
  lctx.drawImage(buf.base, 0, 0)
  lctx.globalCompositeOperation = 'source-over'
  return buf.lit
}
