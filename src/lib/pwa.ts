// ติดตั้งเป็นแอป (PWA): ลงทะเบียน service worker + จับปุ่ม "ติดตั้ง" ของเบราว์เซอร์ไว้ใช้ทีหลัง
import { useEffect, useState } from 'react'

type InstallPrompt = Event & { prompt: () => Promise<void>; userChoice: Promise<{ outcome: string }> }

let deferred: InstallPrompt | null = null
const listeners = new Set<() => void>()
const notify = () => listeners.forEach((f) => f())

export function setupPwa() {
  if (typeof window === 'undefined') return
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault() // เก็บไว้ให้กดจากปุ่มของเราเอง
    deferred = e as InstallPrompt
    notify()
  })
  window.addEventListener('appinstalled', () => {
    deferred = null
    notify()
  })
  // ใช้ service worker เฉพาะเว็บจริง (ตอนพัฒนาไม่ใช้ กันแคชค้าง)
  if (import.meta.env.PROD && 'serviceWorker' in navigator) {
    window.addEventListener('load', () => navigator.serviceWorker.register('/sw.js').catch(() => {}))
  }
}

// เปิดอยู่ในรูปแอปแล้วหรือยัง
export function isStandalone() {
  return (
    window.matchMedia('(display-mode: standalone)').matches ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true
  )
}

// ไอโฟน/ไอแพด ไม่มีปุ่มติดตั้งอัตโนมัติ ต้องกดแชร์ → เพิ่มไปยังหน้าจอโฮม
export function isIos() {
  const ua = navigator.userAgent
  return /iPad|iPhone|iPod/.test(ua) || (ua.includes('Macintosh') && navigator.maxTouchPoints > 1)
}

export function useInstall() {
  const [, force] = useState(0)
  useEffect(() => {
    const f = () => force((n) => n + 1)
    listeners.add(f)
    return () => void listeners.delete(f)
  }, [])
  return {
    canPrompt: deferred !== null,
    installed: isStandalone(),
    ios: isIos(),
    install: async () => {
      if (!deferred) return false
      await deferred.prompt()
      const { outcome } = await deferred.userChoice
      deferred = null
      notify()
      return outcome === 'accepted'
    },
  }
}
