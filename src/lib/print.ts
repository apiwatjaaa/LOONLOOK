// "ลายเดียว" (สกรีนรูปเดียวบนเสื้อ) — ไม่ปูซ้ำ
// วางรูปไว้กลางผืนสี่เหลี่ยมจัตุรัส (ย่อให้พอดี ไม่ตัดรูป)
// พื้นที่รอบ ๆ เติมด้วยสีมุมบนซ้ายของรูป → ดูเหมือนผ้าพื้นสีเดียวกับขอบรูป

/** สีพื้นผ้ารอบรูป: สีพิกเซลมุมบนซ้าย (ถ้าโปร่งใส = ขาว) */
export function printBackground(img: CanvasImageSource): string {
  const c = document.createElement('canvas')
  c.width = 1
  c.height = 1
  const x = c.getContext('2d', { willReadFrequently: true })
  if (!x) return '#ffffff'
  try {
    x.drawImage(img, 0, 0, 1, 1, 0, 0, 1, 1)
    const [r, g, b, a] = x.getImageData(0, 0, 1, 1).data
    if (a < 128) return '#ffffff'
    return `rgb(${r},${g},${b})`
  } catch {
    return '#ffffff'
  }
}

/** ผืนจัตุรัส size×size มีรูปอยู่กลาง (ย่อให้พอดี) พื้นรอบ ๆ = สีขอบรูป */
export function makePrintCanvas(img: HTMLImageElement, size = 512, filter = 'none'): HTMLCanvasElement {
  const c = document.createElement('canvas')
  c.width = size
  c.height = size
  const x = c.getContext('2d')
  if (!x) return c
  x.filter = filter
  x.fillStyle = printBackground(img)
  x.fillRect(0, 0, size, size)
  const iw = img.naturalWidth || size
  const ih = img.naturalHeight || size
  const k = Math.min(size / iw, size / ih)
  const w = iw * k
  const h = ih * k
  x.drawImage(img, (size - w) / 2, (size - h) / 2, w, h)
  x.filter = 'none'
  return c
}
