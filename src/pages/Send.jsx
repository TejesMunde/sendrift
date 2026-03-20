import { useState, useRef, useEffect, useCallback } from 'react'
import { QRCodeSVG } from 'qrcode.react'
import JSZip from 'jszip'
import { connectSocket } from '../lib/socket'
import {
  createPeerConnection,
  generateKeyPair,
  exportPublicKey,
  deriveSharedKey,
  FileSender,
} from '../lib/webrtc'

const STATES = {
  IDLE: 'idle',
  ZIPPING: 'zipping',      // compressing folder client-side
  WAITING: 'waiting',      // room created, waiting for receiver
  HANDSHAKE: 'handshake',  // exchanging keys
  TRANSFERRING: 'transferring',
  DONE: 'done',
  ERROR: 'error',
}

// File types that are already compressed — skip gzip to save CPU
const ALREADY_COMPRESSED = new Set([
  'application/zip', 'application/x-zip-compressed',
  'application/x-rar-compressed', 'application/x-7z-compressed',
  'application/x-tar', 'application/gzip',
  'video/mp4', 'video/webm', 'video/quicktime', 'video/x-matroska',
  'image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/avif',
  'audio/mpeg', 'audio/ogg', 'audio/aac', 'audio/mp4',
])

function shouldCompress(file) {
  return !ALREADY_COMPRESSED.has(file.type)
}

// Build a JSZip from a FileList, preserving relative paths
async function zipFiles(files, onProgress) {
  const zip = new JSZip()

  // Detect if all files share a common folder prefix (folder drop)
  // webkitRelativePath looks like "folderName/subdir/file.ext"
  const hasPaths = Array.from(files).some(f => f.webkitRelativePath)
  const folderName = hasPaths
    ? files[0].webkitRelativePath.split('/')[0]
    : 'files'

  const total = files.length
  let done = 0

  for (const file of files) {
    const path = file.webkitRelativePath || file.name
    zip.file(path, file, { binary: true })
    done++
    onProgress?.(done / total * 0.5) // first 50% = adding files
  }

  const compressionType = shouldCompress(files[0]) ? 'DEFLATE' : 'STORE'

  const blob = await zip.generateAsync(
    {
      type: 'blob',
      compression: compressionType,
      compressionOptions: { level: 6 },
    },
    (meta) => {
      // second 50% = actual compression
      onProgress?.(0.5 + meta.percent / 100 * 0.5)
    }
  )

  // Return as a File so it plugs into existing FileSender unchanged
  return new File([blob], `${folderName}.zip`, { type: 'application/zip' })
}

export default function SendPage({ onBack }) {
  const [state, setState] = useState(STATES.IDLE)

  // selectedFiles holds the raw FileList/array before zipping
  const [selectedFiles, setSelectedFiles] = useState(null)
  // transferFile is what actually gets sent (single file or zipped blob)
  const [transferFile, setTransferFile] = useState(null)
  const [zipProgress, setZipProgress] = useState(0)
  const [isFolder, setIsFolder] = useState(false)

  const [passphrase, setPassphrase] = useState('')
  const [usePassphrase, setUsePassphrase] = useState(false)
  const [roomKey, setRoomKey] = useState('')
  const [progress, setProgress] = useState(0)
  const [speed, setSpeed] = useState(null)
  const [error, setError] = useState('')
  const [dragOver, setDragOver] = useState(false)

  const pcRef = useRef(null)
  const senderRef = useRef(null)
  const keyPairRef = useRef(null)
  const socketRef = useRef(null)
  const lastBytesRef = useRef(0)
  const lastTimeRef = useRef(Date.now())

  const receiveUrl = roomKey
    ? `${window.location.origin}/receive/${roomKey}`
    : ''

  const cleanup = useCallback(() => {
    senderRef.current?.cancel()
    pcRef.current?.close()
    socketRef.current?.disconnect()
  }, [])

  useEffect(() => () => cleanup(), [cleanup])

  const resetIdle = () => {
    setSelectedFiles(null)
    setTransferFile(null)
    setIsFolder(false)
    setZipProgress(0)
    setProgress(0)
    setRoomKey('')
    setError('')
    setState(STATES.IDLE)
  }

  // Handle single file selection
  const handleSingleFile = (f) => {
    if (!f) return
    setIsFolder(false)
    setSelectedFiles([f])
    setTransferFile(f)
  }

  // Handle folder selection (input[webkitdirectory] or drag-drop of folder)
  const handleFolderFiles = (files) => {
    if (!files || files.length === 0) return
    setIsFolder(true)
    setSelectedFiles(Array.from(files))
    setTransferFile(null) // will be zipped on demand
  }

  const onDrop = async (e) => {
    e.preventDefault()
    setDragOver(false)

    const items = Array.from(e.dataTransfer.items || [])
    const files = Array.from(e.dataTransfer.files || [])

    // Check if any dropped item is a directory
    const hasDirectory = items.some(
      (item) => item.webkitGetAsEntry?.()?.isDirectory
    )

    if (hasDirectory) {
      // Collect all files from the dropped directory tree
      const allFiles = []
      const queue = items.map((item) => item.webkitGetAsEntry?.()).filter(Boolean)

      const readEntry = (entry) =>
        new Promise((resolve) => {
          if (entry.isFile) {
            entry.file((f) => {
              // Attach a synthetic webkitRelativePath
              Object.defineProperty(f, 'webkitRelativePath', {
                value: entry.fullPath.replace(/^\//, ''),
                writable: false,
              })
              allFiles.push(f)
              resolve()
            })
          } else if (entry.isDirectory) {
            const reader = entry.createReader()
            const readAll = () =>
              new Promise((res) => {
                reader.readEntries(async (entries) => {
                  if (entries.length === 0) return res()
                  await Promise.all(entries.map(readEntry))
                  await readAll()
                  res()
                })
              })
            readAll().then(resolve)
          } else {
            resolve()
          }
        })

      await Promise.all(queue.map(readEntry))
      if (allFiles.length > 0) handleFolderFiles(allFiles)
    } else if (files.length > 1) {
      // Multiple files dropped — zip them together
      handleFolderFiles(files)
    } else if (files.length === 1) {
      handleSingleFile(files[0])
    }
  }

  const onPaste = useCallback((e) => {
    const f = e.clipboardData?.files[0]
    if (f) handleSingleFile(f)
  }, [])

  useEffect(() => {
    document.addEventListener('paste', onPaste)
    return () => document.removeEventListener('paste', onPaste)
  }, [onPaste])

  const startSend = async () => {
    if (!selectedFiles) return
    setError('')

    let fileToSend = transferFile

    // If folder/multi-file, zip first
    if (isFolder || selectedFiles.length > 1) {
      setState(STATES.ZIPPING)
      setZipProgress(0)
      try {
        fileToSend = await zipFiles(selectedFiles, setZipProgress)
        setTransferFile(fileToSend)
      } catch (err) {
        setError('Failed to compress files: ' + err.message)
        setState(STATES.IDLE)
        return
      }
    }

    try {
      const socket = connectSocket()
      socketRef.current = socket


      const keyPair = await generateKeyPair()
      keyPairRef.current = keyPair
      const pubKey = await exportPublicKey(keyPair)

      const { key, error: roomError } = await new Promise((res) =>
        socket.emit('create-room', res)
      )
      if (roomError) throw new Error(roomError)

      setRoomKey(key)
      setState(STATES.WAITING)

      const pc = createPeerConnection()
      pcRef.current = pc

      pc.onicecandidate = ({ candidate }) => {
        if (candidate) socket.emit('signal', { type: 'candidate', candidate })
      }

      socket.on('receiver-joined', async () => {

        setState(STATES.HANDSHAKE)
        socket.emit('signal', { type: 'pubkey', pubKey })
      })

      socket.on('signal', async (data) => {

        if (data.type === 'pubkey') {
          const sharedKey = await deriveSharedKey(keyPairRef.current.privateKey, data.pubKey)

          setState(STATES.TRANSFERRING)
          lastBytesRef.current = 0
          lastTimeRef.current = Date.now()

          const sender = new FileSender({
            peerConnection: pc,
            sharedKey,
            onProgress: (p) => {
              setProgress(p)
              const now = Date.now()
              const bytesDone = p * fileToSend.size
              const elapsed = (now - lastTimeRef.current) / 1000
              if (elapsed > 0.5) {
                const bps = (bytesDone - lastBytesRef.current) / elapsed
                setSpeed(bps)
                lastBytesRef.current = bytesDone
                lastTimeRef.current = now
              }
            },
            onComplete: () => {
              setState(STATES.DONE)
              socket.emit('transfer-complete')
            },
            onError: (err) => {
              setError(err.message)
              setState(STATES.ERROR)
            },
          })
          senderRef.current = sender

          // Start send() FIRST — this synchronously creates data channels
          // on the peer connection, then asynchronously waits for them to open.
          // Do NOT await: the channels open after the offer/answer/ICE completes.
          sender.send(fileToSend)

          // NOW create the offer — data channels already exist on pc,
          // so the SDP will include SCTP transport negotiation.
          const offer = await pc.createOffer()
          await pc.setLocalDescription(offer)
          socket.emit('signal', { type: 'offer', sdp: offer })
        }

        if (data.type === 'answer') {
          await pc.setRemoteDescription(new RTCSessionDescription(data.sdp))
        }

        if (data.type === 'candidate') {
          await pc.addIceCandidate(new RTCIceCandidate(data.candidate))
        }
      })

      socket.on('peer-disconnected', () => {
        if (state !== STATES.DONE) {
          setError('Receiver disconnected.')
          setState(STATES.ERROR)
        }
      })

    } catch (err) {
      setError(err.message)
      setState(STATES.ERROR)
    }
  }

  const formatBytes = (b) => {
    if (!b && b !== 0) return ''
    if (b > 1e9) return `${(b / 1e9).toFixed(1)} GB`
    if (b > 1e6) return `${(b / 1e6).toFixed(1)} MB`
    if (b > 1e3) return `${(b / 1e3).toFixed(1)} KB`
    return `${b} B`
  }

  const formatSpeed = (bps) => {
    if (!bps) return null
    return `${formatBytes(bps)}/s`
  }

  // Summary label for what's selected
  const selectionLabel = () => {
    if (!selectedFiles) return null
    if (selectedFiles.length === 1 && !isFolder) {
      return { name: selectedFiles[0].name, size: formatBytes(selectedFiles[0].size), tag: null }
    }
    const totalSize = selectedFiles.reduce((acc, f) => acc + f.size, 0)
    const folderName = selectedFiles[0].webkitRelativePath?.split('/')[0]
      || `${selectedFiles.length} files`
    return {
      name: folderName,
      size: formatBytes(totalSize),
      tag: `${selectedFiles.length} files → will be zipped`,
    }
  }

  const sel = selectionLabel()

  return (
    <div className="page">
      <button className="back-btn" onClick={onBack}>← Back</button>
      <h2 className="page-title">Send File</h2>

      {state === STATES.IDLE && (
        <>
          {/* Drop Zone */}
          <div
            className={`dropzone ${dragOver ? 'drag-over' : ''} ${selectedFiles ? 'has-file' : ''}`}
            onDrop={onDrop}
            onDragOver={(e) => { e.preventDefault(); setDragOver(true) }}
            onDragLeave={() => setDragOver(false)}
            onClick={() => document.getElementById('file-input').click()}
          >
            {sel ? (
              <div className="file-info">
                <span className="file-name">{sel.name}</span>
                <span className="file-size">{sel.size}</span>
                {sel.tag && <span className="file-tag">{sel.tag}</span>}
              </div>
            ) : (
              <div className="drop-hint">
                <span className="drop-icon">⟁</span>
                <span>Drop file or folder, click to browse, or paste (Ctrl+V)</span>
              </div>
            )}
          </div>

          {/* Hidden inputs — one for files, one for folders */}
          <input
            id="file-input"
            type="file"
            multiple
            hidden
            onChange={(e) => {
              const files = Array.from(e.target.files)
              if (files.length === 1) handleSingleFile(files[0])
              else if (files.length > 1) handleFolderFiles(files)
            }}
          />

          {/* Folder picker row */}
          <div className="folder-row">
            <button
              className="btn-folder"
              onClick={(e) => {
                e.stopPropagation()
                document.getElementById('folder-input').click()
              }}
            >
              📁 Select folder instead
            </button>
            <input
              id="folder-input"
              type="file"
              webkitdirectory=""
              multiple
              hidden
              onChange={(e) => handleFolderFiles(e.target.files)}
            />
          </div>

          {/* Passphrase toggle */}
          <div className="passphrase-row">
            <label className="toggle-label">
              <input
                type="checkbox"
                checked={usePassphrase}
                onChange={(e) => setUsePassphrase(e.target.checked)}
              />
              <span>Add passphrase lock</span>
            </label>
            {usePassphrase && (
              <input
                className="pass-input"
                type="password"
                placeholder="Enter passphrase..."
                value={passphrase}
                onChange={(e) => setPassphrase(e.target.value)}
              />
            )}
          </div>

          <button
            className="btn-primary send-btn"
            disabled={!selectedFiles}
            onClick={startSend}
          >
            Generate Transfer Key →
          </button>
        </>
      )}

      {/* Zipping state */}
      {state === STATES.ZIPPING && (
        <div className="transfer-block">
          <p className="transfer-filename">
            Compressing {selectedFiles?.length} files into a zip...
          </p>
          <div className="progress-info">
            <span>{Math.round(zipProgress * 100)}%</span>
            <span className="speed">client-side</span>
          </div>
          <div className="progress-bar">
            <div className="progress-fill" style={{ width: `${zipProgress * 100}%` }} />
          </div>
          <p style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 8 }}>
            Files are compressed locally — nothing is uploaded to any server
          </p>
        </div>
      )}

      {state === STATES.WAITING && roomKey && (
        <div className="key-display">
          <p className="key-label">Share this key with the receiver</p>

          <div className="key-code">
            {roomKey.split('').map((d, i) => (
              <span key={i} className="key-digit">{d}</span>
            ))}
          </div>

          <div className="qr-block">
            <QRCodeSVG
              value={receiveUrl}
              size={180}
              bgColor="transparent"
              fgColor="#e8ff47"
              level="M"
            />
            <p className="qr-hint">Scan to open on another device</p>
          </div>

          <div className="waiting-indicator">
            <span className="pulse-dot" />
            Waiting for receiver...
          </div>

          <p className="key-expire">Key expires in 10 minutes</p>
        </div>
      )}

      {state === STATES.HANDSHAKE && (
        <div className="status-block">
          <span className="pulse-dot" />
          Establishing encrypted connection...
        </div>
      )}

      {state === STATES.TRANSFERRING && (
        <div className="transfer-block">
          <div className="progress-info">
            <span>{Math.round(progress * 100)}%</span>
            {speed && <span className="speed">{formatSpeed(speed)}</span>}
          </div>
          <div className="progress-bar">
            <div className="progress-fill" style={{ width: `${progress * 100}%` }} />
          </div>
          <p className="transfer-filename">
            Sending: {transferFile?.name}
            {isFolder && <span className="file-tag" style={{ marginLeft: 8 }}>zipped folder</span>}
          </p>
        </div>
      )}

      {state === STATES.DONE && (
        <div className="done-block">
          <span className="done-icon">✓</span>
          <p>Transfer complete!</p>
          <button className="btn-secondary" onClick={resetIdle}>
            Send another
          </button>
        </div>
      )}

      {state === STATES.ERROR && (
        <div className="error-block">
          <p>⚠ {error}</p>
          <button className="btn-secondary" onClick={resetIdle}>
            Try again
          </button>
        </div>
      )}

      <div className="grid-bg" />
    </div>
  )
}
