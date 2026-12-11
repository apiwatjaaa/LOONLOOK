// Service worker ของลองลุค: เก็บไฟล์เว็บไว้ในเครื่อง → เปิดเป็นแอปได้ และเปิดได้แม้เน็ตไม่ดี
// เปลี่ยนเลขเวอร์ชันเมื่ออยากล้างแคชเก่าทั้งหมด
const VERSION = 'v1'
const SHELL = `longlook-shell-${VERSION}`
const ASSETS = `longlook-assets-${VERSION}`

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(SHELL).then((c) => c.addAll(['/', '/manifest.webmanifest', '/icons/icon-192.png', '/icons/icon-512.png'])),
  )
  self.skipWaiting()
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== SHELL && k !== ASSETS).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  )
})

self.addEventListener('fetch', (event) => {
  const req = event.request
  if (req.method !== 'GET') return
  const url = new URL(req.url)
  if (url.origin !== self.location.origin) return

  // หน้าเว็บ: ใช้ของใหม่จากเน็ตก่อน (ได้เวอร์ชันล่าสุดเสมอ) ถ้าออฟไลน์ใช้หน้าที่เก็บไว้
  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req)
        .then((res) => {
          const copy = res.clone()
          caches.open(SHELL).then((c) => c.put('/', copy))
          return res
        })
        .catch(() => caches.match('/')),
    )
    return
  }

  // ไฟล์ที่ชื่อมีรหัส (assets/) และโมเดล AI (mediapipe/): ไม่เปลี่ยน → ใช้ของในเครื่องก่อน เร็วมาก
  if (url.pathname.startsWith('/assets/') || url.pathname.startsWith('/mediapipe/')) {
    event.respondWith(
      caches.match(req).then(
        (hit) =>
          hit ||
          fetch(req).then((res) => {
            if (res.ok && res.status === 200) {
              const copy = res.clone()
              caches.open(ASSETS).then((c) => c.put(req, copy))
            }
            return res
          }),
      ),
    )
    return
  }

  // ไฟล์อื่น (ไอคอน ฯลฯ): ใช้ของในเครื่องก่อน แล้วอัปเดตเบื้องหลัง
  event.respondWith(
    caches.match(req).then((hit) => {
      const net = fetch(req)
        .then((res) => {
          if (res.ok && res.status === 200) {
            const copy = res.clone()
            caches.open(SHELL).then((c) => c.put(req, copy))
          }
          return res
        })
        .catch(() => hit)
      return hit || net
    }),
  )
})
