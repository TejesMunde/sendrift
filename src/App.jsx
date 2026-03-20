import { useState } from 'react'
import SendPage from './pages/Send'
import ReceivePage from './pages/Receive'
import './index.css'

export default function App() {
  const [page, setPage] = useState('home')
  const [receiveKey, setReceiveKey] = useState('')

  // Check URL for /receive/:key
  const path = window.location.pathname
  if (path.startsWith('/receive/') && page === 'home') {
    const key = path.split('/receive/')[1]
    if (key && /^\d{6}$/.test(key)) {
      setReceiveKey(key)
      setPage('receive')
    }
  }

  if (page === 'send') return <SendPage onBack={() => setPage('home')} />
  if (page === 'receive') return <ReceivePage onBack={() => setPage('home')} initialKey={receiveKey} />

  return (
    <div className="home">
      <div className="home-inner">
        <div className="logo-block">
          <span className="logo-icon">⟁</span>
          <h1 className="logo-text">SENDRIFT</h1>
          <p className="logo-sub">Direct. Encrypted. Peer-to-peer.</p>
        </div>

        <div className="home-actions">
          <button className="btn-primary" onClick={() => setPage('send')}>
            <span className="btn-icon">↑</span>
            Send a File
          </button>
          <button className="btn-secondary" onClick={() => setPage('receive')}>
            <span className="btn-icon">↓</span>
            Receive a File
          </button>
        </div>

        <div className="home-features">
          <div className="feat">
            <span>⟁</span> No server storage
          </div>
          <div className="feat">
            <span>⟁</span> AES-256 encrypted
          </div>
          <div className="feat">
            <span>⟁</span> No account needed
          </div>
        </div>
      </div>
      <div className="grid-bg" />
    </div>
  )
}
