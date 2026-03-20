import { useState, useRef, useEffect } from 'react'
import { connectSocket } from '../lib/socket'
import {
  createPeerConnection,
  generateKeyPair,
  exportPublicKey,
  deriveSharedKey,
  FileReceiver,
} from '../lib/webrtc'

const STATES = {
  IDLE: 'idle',
  CONNECTING: 'connecting',
  HANDSHAKE: 'handshake',
  RECEIVING: 'receiving',
  DONE: 'done',
  ERROR: 'error',
}

export default function ReceivePage({ onBack, initialKey = '' }) {
  const [state, setState] = useState(STATES.IDLE)
  const [keyInput, setKeyInput] = useState(initialKey)
  const [meta, setMeta] = useState(null)
  const [progress, setProgress] = useState(0)
  const [speed, setSpeed] = useState(null)
  const [downloadUrl, setDownloadUrl] = useState('')
  const [fileName, setFileName] = useState('')
  const [error, setError] = useState('')
  const [accepted, setAccepted] = useState(false)

  const pcRef = useRef(null)
  const socketRef = useRef(null)
  const keyPairRef = useRef(null)
  const lastBytesRef = useRef(0)
  const lastTimeRef = useRef(Date.now())

  useEffect(() => {
    if (initialKey && /^\d{6}$/.test(initialKey)) {
      // Auto-connect if key came from URL/QR
      joinRoom(initialKey)
    }
  }, [])

  const cleanup = () => {
    pcRef.current?.close()
    socketRef.current?.disconnect()
  }

  useEffect(() => () => cleanup(), [])

  const joinRoom = async (key) => {
    const trimmed = (key || keyInput).trim()
    if (!/^\d{6}$/.test(trimmed)) {
      setError('Please enter a valid 6-digit key.')
      return
    }
    setError('')
    setState(STATES.CONNECTING)

    try {
      const socket = connectSocket()
      socketRef.current = socket


      const keyPair = await generateKeyPair()
      keyPairRef.current = keyPair
      const pubKey = await exportPublicKey(keyPair)

      const { ok, error: joinError } = await new Promise((res) =>
        socket.emit('join-room', trimmed, res)
      )
      if (joinError) throw new Error(joinError)

      setState(STATES.HANDSHAKE)

      const pc = createPeerConnection()
      pcRef.current = pc

      pc.onicecandidate = ({ candidate }) => {
        if (candidate) socket.emit('signal', { type: 'candidate', candidate })
      }

      socket.on('signal', async (data) => {

        if (data.type === 'pubkey') {
          // Derive shared key, send our pubkey back
          const sharedKey = await deriveSharedKey(keyPairRef.current.privateKey, data.pubKey)
          socket.emit('signal', { type: 'pubkey', pubKey })

          // Setup receiver
          new FileReceiver({
            peerConnection: pc,
            sharedKey,
            onMeta: (m) => {
              setMeta(m)
              setState(STATES.RECEIVING)
            },
            onProgress: (p) => {
              setProgress(p)
              if (!meta) return
              const now = Date.now()
              const bytesDone = p * (meta?.size || 0)
              const elapsed = (now - lastTimeRef.current) / 1000
              if (elapsed > 0.5) {
                const bps = (bytesDone - lastBytesRef.current) / elapsed
                setSpeed(bps)
                lastBytesRef.current = bytesDone
                lastTimeRef.current = now
              }
            },
            onComplete: ({ url, name }) => {
              setDownloadUrl(url)
              setFileName(name)
              setState(STATES.DONE)
            },
            onError: (err) => {
              setError(err.message)
              setState(STATES.ERROR)
            },
          })
        }

        if (data.type === 'offer') {
          await pc.setRemoteDescription(new RTCSessionDescription(data.sdp))
          const answer = await pc.createAnswer()
          await pc.setLocalDescription(answer)
          socket.emit('signal', { type: 'answer', sdp: answer })
        }

        if (data.type === 'candidate') {
          await pc.addIceCandidate(new RTCIceCandidate(data.candidate))
        }
      })

      socket.on('peer-disconnected', () => {
        if (state !== STATES.DONE) {
          setError('Sender disconnected.')
          setState(STATES.ERROR)
        }
      })

    } catch (err) {
      setError(err.message)
      setState(STATES.ERROR)
    }
  }

  const formatBytes = (b) => {
    if (!b) return ''
    if (b > 1e9) return `${(b / 1e9).toFixed(1)} GB`
    if (b > 1e6) return `${(b / 1e6).toFixed(1)} MB`
    if (b > 1e3) return `${(b / 1e3).toFixed(1)} KB`
    return `${b} B`
  }

  const formatSpeed = (bps) => {
    if (!bps) return null
    return `${formatBytes(bps)}/s`
  }

  return (
    <div className="page">
      <button className="back-btn" onClick={onBack}>← Back</button>
      <h2 className="page-title">Receive File</h2>

      {state === STATES.IDLE && (
        <div className="key-entry">
          <p className="key-entry-label">Enter the 6-digit key from the sender</p>
          <div className="key-input-row">
            {[0,1,2,3,4,5].map(i => (
              <input
                key={i}
                id={`k${i}`}
                className="key-digit-input"
                type="text"
                inputMode="numeric"
                maxLength={1}
                value={keyInput[i] || ''}
                onChange={(e) => {
                  const val = e.target.value.replace(/\D/, '')
                  const arr = keyInput.split('')
                  arr[i] = val
                  const newKey = arr.join('')
                  setKeyInput(newKey)
                  if (val && i < 5) document.getElementById(`k${i+1}`)?.focus()
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Backspace' && !keyInput[i] && i > 0) {
                    document.getElementById(`k${i-1}`)?.focus()
                  }
                }}
              />
            ))}
          </div>
          {error && <p className="error-text">{error}</p>}
          <button
            className="btn-primary"
            disabled={keyInput.length < 6}
            onClick={() => joinRoom()}
          >
            Connect →
          </button>
        </div>
      )}

      {state === STATES.CONNECTING && (
        <div className="status-block">
          <span className="pulse-dot" />
          Joining room...
        </div>
      )}

      {state === STATES.HANDSHAKE && (
        <div className="status-block">
          <span className="pulse-dot" />
          Establishing encrypted connection...
        </div>
      )}

      {state === STATES.RECEIVING && meta && (
        <div className="transfer-block">
          <div className="file-preview">
            <span className="file-name">{meta.name}</span>
            <span className="file-size">{formatBytes(meta.size)}</span>
          </div>
          <div className="progress-info">
            <span>{Math.round(progress * 100)}%</span>
            {speed && <span className="speed">{formatSpeed(speed)}</span>}
          </div>
          <div className="progress-bar">
            <div className="progress-fill" style={{ width: `${progress * 100}%` }} />
          </div>
        </div>
      )}

      {state === STATES.DONE && (
        <div className="done-block">
          <span className="done-icon">✓</span>
          <p>Transfer complete!</p>
          <a className="btn-primary download-btn" href={downloadUrl} download={fileName}>
            ↓ Download {fileName}
          </a>
          <button className="btn-secondary" onClick={() => {
            setState(STATES.IDLE)
            setKeyInput('')
            setProgress(0)
            setDownloadUrl('')
            setMeta(null)
          }}>
            Receive another
          </button>
        </div>
      )}

      {state === STATES.ERROR && (
        <div className="error-block">
          <p>⚠ {error}</p>
          <button className="btn-secondary" onClick={() => {
            setState(STATES.IDLE)
            setError('')
            setKeyInput('')
          }}>
            Try again
          </button>
        </div>
      )}

      <div className="grid-bg" />
    </div>
  )
}
