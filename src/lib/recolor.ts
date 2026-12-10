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
  waistY?: number // เส้นเอวจริงที่หาได้ (สัดส่วนความสูง) เฟรมก่อน ใช้กันสั่น
}

export function makeBuffers(): RecolorBuffers {
  const mk = () => document.createElement('canvas')
  return { fitted: mk(), base: mk(), lit: mk(), shade: mk(), soft: mk(), probe: mk() }
}

/**
 * หาเส้นเอวจริงจากภาพกล้อง: รอยต่อระหว่างเสื้อจริงกับกางเกงจริง (เช่น เสื้อขาว/กางเกงดำ)
 * ย่อภาพ → ไล่ทีละแถวช่วงสะโพก ดูความสว่างเฉลี่ยกลางลำตัว แถวที่สว่าง/มืดเปลี่ยนแรงสุด = เอว
 * คืนค่า y (พิกเซล) หรือ null ถ้าไม่ชัด (เสื้อกับกางเกงสีใกล้กัน)
 */
function realWaistY(src: CanvasImageSource, w: number, h: number, lm: Landmark[], buf: RecolorBuffers): number | null {
  const pw = 96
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
  // กลางลำตัว: ช่วงกลาง 60% ระหว่างสะโพกซ้าย-ขวา (เลี่ยงแขน/มือที่อยู่ข้างตัว)
  const xa = Math.min(hR.x, hL.x), xb = Math.max(hR.x, hL.x)
  const x0 = Math.max(0, Math.floor((xa + (xb - xa) * 0.2) * pw))
  const x1 = Math.min(pw - 1, Math.ceil((xb - (xb - xa) * 0.2) * pw))
  if (x1 - x0 < 2) return null
  const y0 = Math.max(2, Math.floor((hipY - T * 0.25) * ph))
  const y1 = Math.min(ph - 3, Math.ceil((hipY + T * 0.25) * ph))
  const row: number[] = []
  for (let y = 0; y < ph; y++) {
    if (y < y0 - 2 || y > y1 + 2) { row.push(0); continue }
    let sum = 0
    for (let xx = x0; xx <= x1; xx++) {
      const i = (y * pw + xx) * 4
      sum += d[i] * 0.299 + d[i + 1] * 0.587 + d[i + 2] * 0.114
    }
    row.push(sum / (x1 - x0 + 1))
  }
  let best = 0, bestY = -1
  for (let y = y0; y <= y1; y++) {
    const diff = Math.abs((row[y + 1] + row[y + 2]) / 2 - (row[y - 1] + row[y - 2]) / 2)
    if (diff > best) { best = diff; bestY = y }
  }
  if (best < 40 || bestY < 0) return null // สีเสื้อกับกางเกงใกล้กันเกินไป หาไม่ได้
  return ((bestY + 0.5) / ph) * h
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
  if (lm) {
    const p = (i: number) => ({ x: lm[i].x * w, y: lm[i].y * h })
    const sR = p(12), sL = p(11), hR = p(24), hL = p(23)
    unit = Math.hypot(sL.x - sR.x, sL.y - sR.y) / 4 || unit
    center = { x: (sR.x + sL.x) / 2, y: (sR.y + sL.y) / 2 }
    if (hipsVisible(lm)) {
      if (gapY !== null) {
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
        let real = realWaistY(src, w, h, lm, buf)
        if (real !== null) {
          // กันสั่น: ขยับจากค่าเดิมทีละน้อย (ถ้าค่าเดิมห่างไม่มาก)
          const prev = buf.waistY !== undefined ? buf.waistY * h : null
          if (prev !== null && Math.abs(prev - real) < h * 0.05) real = prev + (real - prev) * 0.3
          buf.waistY = real / h
          const dy = real - (waist[0].y + waist[1].y) / 2
          waist = [{ x: waist[0].x, y: waist[0].y + dy }, { x: waist[1].x, y: waist[1].y + dy }]
        } else if (top?.shirt) {
          // ...แต่ไม่เกินใต้สะโพก 12% ของความยาวลำตัว (ชายเสื้อจริงไม่ยาวกว่านี้)
          // กันกรณีรูปเสื้อมีกางเกงสีเดียวกันติดมา (เช่น ชุดบอล) แล้วเสื้อยาวลงมาทับต้นขา
          const hipY = (hR.y + hL.y) / 2
          const maxHem = hipY + (hipY - center.y) * 0.12
          const hem = Math.min(shirtPlace(lm, w, h, top.shirt).hemY, maxHem)
          const dy = hem - (waist[0].y + waist[1].y) / 2
          if (dy > 0) waist = [{ x: waist[0].x, y: waist[0].y + dy }, { x: waist[1].x, y: waist[1].y + dy }]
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
      fctx.drawImage(cut.canvas, -cut.cx * k, at.top, cut.canvas.width * k, cut.canvas.height * k)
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

  // ตัดให้อยู่เฉพาะเสื้อผ้า
  fctx.globalCompositeOperation = 'destination-in'
  fctx.drawImage(mask, 0, 0, w, h)
  // ...และเฉพาะเสื้อผ้าของคนที่ลองสวม (ไม่ย้อมคนข้าง ๆ)
  const mine = lm ? personClothes(mask, lm, buf) : null
  if (mine) fctx.drawImage(mine, 0, 0, w, h)
  fctx.globalCompositeOperation = 'source-over'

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
