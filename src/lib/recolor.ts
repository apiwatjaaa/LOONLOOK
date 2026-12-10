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
}

export function makeBuffers(): RecolorBuffers {
  const mk = () => document.createElement('canvas')
  return { fitted: mk(), base: mk(), lit: mk(), shade: mk(), soft: mk() }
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
        if (top?.shirt) {
          const dy = shirtPlace(lm, w, h, top.shirt).hemY - (waist[0].y + waist[1].y) / 2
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
  lctx.drawImage(buf.base, 0, 0)
  lctx.globalCompositeOperation = 'soft-light'
  lctx.globalAlpha = strength
  lctx.drawImage(buf.shade, 0, 0)
  lctx.drawImage(soft, 0, 0, w, h)
  lctx.globalCompositeOperation = 'multiply'
  lctx.globalAlpha = 0.2
  lctx.drawImage(buf.shade, 0, 0)
  lctx.globalAlpha = 1
  lctx.globalCompositeOperation = 'destination-in'
  lctx.drawImage(buf.base, 0, 0)
  lctx.globalCompositeOperation = 'source-over'
  return buf.lit
}
