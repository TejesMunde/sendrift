// WebRTC P2P file transfer core
// Handles: chunking, backpressure, E2E encryption, parallel data channels, progress

const CHUNK_SIZE = 256 * 1024; // 256KB
const NUM_CHANNELS = 4; // parallel data channels for throughput
const BUFFER_THRESHOLD = 1 * 1024 * 1024; // 1MB bufferedAmount high watermark

// ── Crypto Helpers ──────────────────────────────────────────────────────────

export async function generateKeyPair() {
  return crypto.subtle.generateKey(
    { name: 'ECDH', namedCurve: 'P-256' },
    true,
    ['deriveKey']
  );
}

export async function exportPublicKey(keyPair) {
  const raw = await crypto.subtle.exportKey('raw', keyPair.publicKey);
  return btoa(String.fromCharCode(...new Uint8Array(raw)));
}

export async function deriveSharedKey(privateKey, remotePubKeyB64) {
  const raw = Uint8Array.from(atob(remotePubKeyB64), c => c.charCodeAt(0));
  const remotePubKey = await crypto.subtle.importKey(
    'raw', raw, { name: 'ECDH', namedCurve: 'P-256' }, false, []
  );
  return crypto.subtle.deriveKey(
    { name: 'ECDH', public: remotePubKey },
    privateKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}

export async function encryptChunk(sharedKey, chunk) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encrypted = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    sharedKey,
    chunk
  );
  // Prepend IV (12 bytes) to encrypted data
  const result = new Uint8Array(12 + encrypted.byteLength);
  result.set(iv, 0);
  result.set(new Uint8Array(encrypted), 12);
  return result;
}

export async function decryptChunk(sharedKey, data) {
  const iv = data.slice(0, 12);
  const encrypted = data.slice(12);
  return crypto.subtle.decrypt({ name: 'AES-GCM', iv }, sharedKey, encrypted);
}

// ── Passphrase Key Derivation ────────────────────────────────────────────────

export async function deriveKeyFromPassphrase(passphrase) {
  const enc = new TextEncoder();
  const keyMaterial = await crypto.subtle.importKey(
    'raw', enc.encode(passphrase), { name: 'PBKDF2' }, false, ['deriveKey']
  );
  return crypto.subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt: enc.encode('sendrift-salt'),
      iterations: 100000,
      hash: 'SHA-256',
    },
    keyMaterial,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}

// ── Sender ───────────────────────────────────────────────────────────────────

export class FileSender {
  constructor({ peerConnection, sharedKey, onProgress, onComplete, onError }) {
    this.pc = peerConnection;
    this.sharedKey = sharedKey;
    this.onProgress = onProgress;
    this.onComplete = onComplete;
    this.onError = onError;
    this.channels = [];
    this.cancelled = false;
  }

  async send(file) {
    try {
      // Create parallel data channels
      for (let i = 0; i < NUM_CHANNELS; i++) {
        const ch = this.pc.createDataChannel(`file-${i}`, { ordered: true });
        ch.binaryType = 'arraybuffer';
        ch.bufferedAmountLowThreshold = CHUNK_SIZE;
        this.channels.push(ch);
      }

      // Wait for all channels to open
      await Promise.all(this.channels.map(ch =>
        new Promise(resolve => {
          if (ch.readyState === 'open') resolve();
          else ch.onopen = resolve;
        })
      ));

      const totalChunks = Math.ceil(file.size / CHUNK_SIZE);
      let sentBytes = 0;

      // Send metadata on channel 0
      const meta = JSON.stringify({
        name: file.name,
        size: file.size,
        type: file.type,
        totalChunks,
        numChannels: NUM_CHANNELS,
      });
      this.channels[0].send(meta);

      // Read file as ArrayBuffer
      const buffer = await file.arrayBuffer();

      // Stripe chunks across channels
      for (let i = 0; i < totalChunks; i++) {
        if (this.cancelled) return;

        const start = i * CHUNK_SIZE;
        const end = Math.min(start + CHUNK_SIZE, file.size);
        const chunk = buffer.slice(start, end);

        const channelIdx = i % NUM_CHANNELS;
        const ch = this.channels[channelIdx];

        // Backpressure: wait if buffer is full
        if (ch.bufferedAmount > BUFFER_THRESHOLD) {
          await new Promise(resolve => {
            ch.onbufferedamountlow = resolve;
          });
        }

        // Encrypt chunk
        const encrypted = await encryptChunk(this.sharedKey, chunk);

        // Send: [4-byte chunkIndex][encrypted data]
        const packet = new Uint8Array(4 + encrypted.byteLength);
        new DataView(packet.buffer).setUint32(0, i);
        packet.set(encrypted, 4);

        ch.send(packet.buffer);
        sentBytes += (end - start);
        this.onProgress?.(sentBytes / file.size);
      }

      // Send EOF signal
      this.channels[0].send(JSON.stringify({ type: 'eof' }));
      this.onComplete?.();
    } catch (err) {
      this.onError?.(err);
    }
  }

  cancel() {
    this.cancelled = true;
    this.channels.forEach(ch => ch.close());
  }
}

// ── Receiver ─────────────────────────────────────────────────────────────────

export class FileReceiver {
  constructor({ peerConnection, sharedKey, onMeta, onProgress, onComplete, onError }) {
    this.pc = peerConnection;
    this.sharedKey = sharedKey;
    this.onMeta = onMeta;
    this.onProgress = onProgress;
    this.onComplete = onComplete;
    this.onError = onError;

    this.meta = null;
    this.chunks = [];
    this.receivedCount = 0;

    this.pc.ondatachannel = (event) => this._handleChannel(event.channel);
  }

  _handleChannel(channel) {
    channel.binaryType = 'arraybuffer';

    channel.onmessage = async (event) => {
      try {
        if (typeof event.data === 'string') {
          const parsed = JSON.parse(event.data);
          if (parsed.type === 'eof') {
            this._assemble();
          } else if (parsed.name) {
            // Metadata
            this.meta = parsed;
            this.chunks = new Array(parsed.totalChunks);
            this.onMeta?.(parsed);
          }
          return;
        }

        // Binary chunk: [4-byte index][encrypted data]
        const view = new DataView(event.data);
        const chunkIndex = view.getUint32(0);
        const encrypted = event.data.slice(4);

        const decrypted = await decryptChunk(this.sharedKey, new Uint8Array(encrypted));
        this.chunks[chunkIndex] = decrypted;
        this.receivedCount++;

        this.onProgress?.(this.receivedCount / this.meta.totalChunks);
      } catch (err) {
        this.onError?.(err);
      }
    };
  }

  _assemble() {
    try {
      const blob = new Blob(this.chunks, { type: this.meta.type });
      const url = URL.createObjectURL(blob);
      this.onComplete?.({ url, name: this.meta.name, size: this.meta.size, type: this.meta.type });
    } catch (err) {
      this.onError?.(err);
    }
  }
}

// ── RTCPeerConnection factory ────────────────────────────────────────────────

export function createPeerConnection() {
  return new RTCPeerConnection({
    iceServers: [
      { urls: 'stun:stun.l.google.com:19302' },
      { urls: 'stun:stun1.l.google.com:19302' },
    ],
  });
}
