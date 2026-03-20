# SENDRIFT ⟁

> Direct. Encrypted. Peer-to-peer file transfer.

A secure, serverless P2P file transfer application built with React, Vite, WebRTC, and Vercel Serverless Functions. Send files directly between devices without any intermediate storage—files never touch a server, only the signaling data does.

---

## Table of Contents

1. [Key Features](#key-features)
2. [Tech Stack](#tech-stack)
3. [Prerequisites](#prerequisites)
4. [Getting Started](#getting-started)
5. [Architecture Overview](#architecture-overview)
6. [Environment Variables](#environment-variables)
7. [Available Scripts](#available-scripts)
8. [Deployment](#deployment)
9. [Troubleshooting](#troubleshooting)
10. [Contributing](#contributing)
11. [License](#license)

---

## Key Features

| Feature | Description |
|---------|-------------|
| **Pure P2P Transfer** | Files transfer directly between browsers via WebRTC DataChannels—no server storage |
| **E2E Encryption** | AES-256-GCM encryption with ECDH key exchange |
| **Parallel Channels** | 4 simultaneous DataChannels for maximum throughput |
| **Smart Chunking** | 256KB chunks with backpressure handling |
| **6-Digit Key** | Easy-to-share room keys with QR code support |
| **Folder Transfer** | Drag-and-drop folders with automatic ZIP compression |
| **Clipboard Paste** | Ctrl+V to instantly send screenshots or copied files |
| **Passphrase Lock** | Optional additional encryption layer |
| **Auto-Expiry** | Rooms expire after 10 minutes of inactivity |
| **Rate Limiting** | 30 rooms/IP/minute to prevent abuse |

---

## Tech Stack

| Layer | Technology |
|-------|------------|
| **Frontend** | React 18 + Vite |
| **Styling** | CSS (custom) |
| **P2P Protocol** | WebRTC DataChannels |
| **Encryption** | Web Crypto API (ECDH + AES-GCM) |
| **API** | Vercel Serverless Functions |
| **Storage** | In-memory (dev) / Upstash Redis (prod) |
| **Hosting** | Vercel |

---

## Prerequisites

Before running SENDRIFT locally, ensure you have:

- **Node.js** 18.x or later
- **npm** 9.x or later (or pnpm/yarn)
- **Git** for version control
- A modern browser with WebRTC support:

| Browser | Minimum Version |
|---------|----------------|
| Chrome | 56+ |
| Firefox | 42+ |
| Safari | 15+ |
| Edge | 79+ |

---

## Getting Started

### 1. Clone the Repository

```bash
git clone https://github.com/yourusername/sendrift.git
cd sendrift
```

### 2. Install Dependencies

```bash
npm install
```

### 3. Configure Environment Variables (Optional)

For local development with in-memory storage, no configuration is needed. For production with Redis:

```bash
cp .env.example .env
# Edit .env with your Upstash Redis credentials
```

### 4. Start Development Server

```bash
npm run dev
```

The app will be available at `http://localhost:5173`

### 5. Test P2P Transfer

Open two browser windows:

1. **Sender**: Click "Send a File" → drop a file → get the 6-digit key
2. **Receiver**: Click "Receive a File" → enter the key → download starts

---

## Architecture Overview

### Directory Structure

```
sendrift/
├── api/                          # Vercel Serverless Functions
│   ├── rooms.js                  # Room creation & listing
│   ├── rooms/
│   │   └── [key].js            # Room operations (GET, DELETE)
│   ├── signal/
│   │   └── [key].js            # WebRTC signaling
│   └── utils/
│       └── storage.js           # Storage abstraction (Redis/in-memory)
├── src/                         # React frontend source
│   ├── lib/
│   │   ├── webrtc.js           # WebRTC & encryption logic
│   │   └── socket.js           # HTTP polling for signaling
│   ├── pages/
│   │   ├── Send.jsx            # File sender UI
│   │   └── Receive.jsx         # File receiver UI
│   ├── App.jsx                 # Main app component
│   ├── main.jsx                # React entry point
│   └── index.css               # Global styles
├── dist/                        # Built frontend (production)
├── index.html                   # HTML entry point
├── package.json                 # Dependencies
├── vite.config.js              # Vite configuration
├── vercel.json                 # Vercel routing config
└── .env.example               # Environment variables template
```

### Request Lifecycle

```
┌─────────────────────────────────────────────────────────────────────────┐
│                         SENDER                                        │
│  1. Creates room → POST /api/rooms                                   │
│     ← Returns 6-digit key                                             │
│                                                                         │
│  2. Displays key + QR code                                            │
│                                                                         │
│  3. Polls for receiver → GET /api/rooms/:key                         │
│                                                                         │
│  4. When receiver joins:                                              │
│     - Generate ECDH key pair                                          │
│     - POST /api/signal/:key (type: pubkey)                           │
│     - Receive receiver's pubkey                                        │
│     - Derive shared AES-256 key                                        │
│     - Create WebRTC offer → POST /api/signal/:key (type: offer)       │
└────────────────────────────────────────────────────────────────────┬────┘
                                                                     │
                                    SIGNALING SERVER                   │
                                    (Vercel Functions)                │
                                                                     │
┌────────────────────────────────────────────────────────────────┬────┘
│                         RECEIVER                                 │
│  1. Enters key → POST /api/rooms (key in body)                │
│     ← Marks room as having receiver                            │
│                                                                     │
│  2. Polls for signals → GET /api/signal/:key?since=timestamp   │
│                                                                     │
│  3. Receives pubkey + offer:                                     │
│     - Generate ECDH key pair                                     │
│     - Derive shared AES-256 key                                  │
│     - Create WebRTC answer → POST /api/signal/:key (type: answer)│
│                                                                     │
│  4. WebRTC DataChannel established (P2P)                         │
│                                                                     │
│  5. File chunks received, decrypted, reassembled → Download      │
└─────────────────────────────────────────────────────────────────┘
```

### Data Flow

```
┌──────────────┐     Signaling (HTTPS)      ┌──────────────┐
│   SENDER     │ ◄────────────────────────► │   RECEIVER   │
│   Browser   │                            │   Browser    │
└──────┬───────┘                            └──────┬───────┘
       │                                            │
       │     ┌──────────────────────────────┐     │
       │     │  1. ECDH Key Exchange         │     │
       │     │     (P-256 curve)             │     │
       │     └──────────────────────────────┘     │
       │              │                           │
       │     ┌────────▼─────────┐                │
       │     │  2. AES-256-GCM  │                │
       │     │  Derived Shared  │                │
       │     │  Encryption Key  │                │
       │     └─────────────────┘                │
       │              │                           │
       │     ┌────────▼─────────┐                │
       │     │  3. File Split   │                │
       │     │  256KB chunks    │                │
       │     │  4 parallel chs   │                │
       │     └────────┬─────────┘                │
       │              │                           │
       │     ┌────────▼─────────┐                │
       │     │  4. Encrypt each │                │
       │     │  chunk + send   │                │
       │     └─────────────────┘                │
       │              │                           │
       │              ▼                           │
       │     ═══════════════════════               │
       │     WebRTC DataChannel (P2P)            │
       │     ═══════════════════════               │
       │              │                           │
       │     ┌────────▼─────────┐                │
       │     │  5. Decrypt &   │                │
       │     │  reassemble    │                │
       │     └─────────────────┘                │
       │                                            │
       └──────────────────────────────────────────┘
```

### Security Model

| What the Server Sees | What the Server Doesn't See |
|---------------------|------------------------------|
| Room keys (6-digit, ephemeral) | File data (P2P only) |
| Signaling metadata (SDP/ICE) | Encryption keys (client-side) |
| IP addresses (rate limiting) | File metadata (filename, size) |
| Timestamps (TTL tracking) | Passphrases (if used) |

---

## Environment Variables

| Variable | Required | Description |
|----------|----------|-------------|
| `UPSTASH_REDIS_REST_URL` | No | Upstash Redis REST URL for production |
| `UPSTASH_REDIS_REST_TOKEN` | No | Upstash Redis REST token for production |

### Getting Upstash Redis

1. Sign up at [upstash.com](https://upstash.com)
2. Create a new Redis database
3. Copy the `REST URL` and `REST TOKEN`
4. Add them to your Vercel project environment variables

**Note**: Without Redis configured, the app uses in-memory storage which is suitable for development but loses data on server cold starts.

---

## Available Scripts

| Command | Description |
|---------|-------------|
| `npm run dev` | Start Vite development server (port 5173) |
| `npm run build` | Build frontend for production |
| `npm run preview` | Preview production build locally |

### Build Output

The production build is output to the `dist/` directory with the following structure:

```
dist/
├── index.html
└── assets/
    ├── index-[hash].js
    └── index-[hash].css
```

---

## Deployment

### Vercel (Recommended)

#### Option 1: Vercel CLI

```bash
npm i -g vercel
vercel login
vercel
```

Follow the prompts:
- Set up and deploy? **Yes**
- Which scope? **Your Vercel team**
- Link to existing project? **No** (or Yes if you connected GitHub)
- Project name: **sendrift** (or your preference)
- Directory? **./**
- Want to modify settings? **No**

#### Option 2: GitHub Integration

1. Push your code to GitHub:
   ```bash
   git init
   git add .
   git commit -m "Initial commit"
   git branch -M main
   git remote add origin https://github.com/yourusername/sendrift.git
   git push -u origin main
   ```

2. Go to [vercel.com/new](https://vercel.com/new)

3. Click "Add New..." → "Project"

4. Import your GitHub repository

5. Click "Deploy" — no configuration needed!

#### Environment Variables in Vercel

For production with Redis persistence:

1. Go to your Vercel project → Settings → Environment Variables
2. Add:
   - `UPSTASH_REDIS_REST_URL` = your Upstash URL
   - `UPSTASH_REDIS_REST_TOKEN` = your Upstash token
3. Redeploy (or set to apply automatically)

### Custom Domain

After deployment, you can add a custom domain in Vercel project settings.

---

## Troubleshooting

### Common Issues

#### "Connection failed" / "Room not found"

| Cause | Solution |
|-------|----------|
| Key expired (10 min) | Generate a new key |
| Wrong key entered | Verify 6-digit match |
| Browser closed on one side | Keep both pages open |

#### Transfer stuck at 0%

| Cause | Solution |
|-------|----------|
| WebRTC not supported | Use a modern browser |
| Firewall blocking | Check browser console for ICE errors |
| Tab backgrounded (mobile) | Keep tab active during transfer |

#### Rate Limited (429)

```
Too many requests. Max 30 rooms per minute per IP.
```

- Wait 60 seconds before creating more rooms
- This typically happens during heavy testing

#### Cold Start Errors

The first request after a period of inactivity may be slow:
- Retry the action — second attempt usually succeeds

### Browser Console Errors

If you encounter WebRTC errors, check:

1. **Network tab** — ensure API calls succeed
2. **ICE candidates** — look for `icecandidate` events in console
3. **WebRTC support** — verify browser supports RTCPeerConnection

### Network Requirements

For P2P transfer to work, both devices need:
- UDP connectivity (for WebRTC)
- Or TURN server fallback (for strict NATs)

---

## Contributing

Contributions are welcome! Please follow these steps:

### 1. Fork the Repository

Click the "Fork" button on GitHub.

### 2. Create a Feature Branch

```bash
git checkout -b feature/your-feature-name
```

### 3. Make Your Changes

- Follow the existing code style
- Add comments for complex logic
- Test your changes locally

### 4. Commit Your Changes

```bash
git add .
git commit -m "Add: your feature description"
```

### 5. Push to GitHub

```bash
git push origin feature/your-feature-name
```

### 6. Create a Pull Request

Go to your fork on GitHub and create a PR against `main`.

### Development Tips

- Use `npm run dev` for hot-reloading
- Check browser console for errors
- Test with two browser windows for P2P functionality

---

## License

MIT License

Copyright (c) 2024 SENDRIFT

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

---

<p align="center">
  <sub>Built with 🔒 P2P, React, and Vercel</sub>
</p>
