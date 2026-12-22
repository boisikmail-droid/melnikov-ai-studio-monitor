import React from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
import './sections.css'
async function openStudio() {
  const ticket = location.hash.match(/^#studio=([a-f0-9-]{36})$/)?.[1]
  if (ticket) {
    history.replaceState(null, '', '#10/')
    try {
      const response = await fetch('/api/unlock', {
        method: 'POST',
        headers: { 'X-Monitor': '1', 'Content-Type': 'application/json' },
        body: JSON.stringify({ ticket }),
      })
      if (response.ok) sessionStorage.setItem('studio-control', (await response.json()).control)
    } catch {}
  }
  createRoot(document.getElementById('root')!).render(<App />)
}
void openStudio()
