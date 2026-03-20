import { getRoom, setRoom, deleteRoom, roomExists, addSignal, ROOM_TTL } from './utils/storage.js';

const MAX_ROOMS_PER_IP = 30;
const inMemoryRateLimit = new Map();

function generateKey() {
  return String(Math.floor(Math.random() * 900000) + 100000);
}

function isValidKey(key) {
  return /^\d{6}$/.test(key);
}

function getClientIp(req) {
  return req.headers['x-forwarded-for']?.split(',')[0]?.trim() || 
         req.headers['x-real-ip'] || 
         req.socket?.remoteAddress || 
         'unknown';
}

function checkRateLimit(ip) {
  const now = Date.now();
  const windowStart = now - 60000;
  
  const requests = inMemoryRateLimit.get(ip) || [];
  const recentRequests = requests.filter(t => t > windowStart);
  
  if (recentRequests.length >= MAX_ROOMS_PER_IP) {
    return false;
  }
  
  recentRequests.push(now);
  inMemoryRateLimit.set(ip, recentRequests);
  return true;
}

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, PING, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  if (req.method === 'PING') {
    const { key, role } = req.body || {};
    
    if (!key || !isValidKey(key)) {
      return res.status(400).json({ error: 'Invalid key' });
    }
    
    const room = await getRoom(key);
    if (!room) {
      return res.status(404).json({ error: 'Room not found' });
    }
    
    if (role === 'sender') {
      room.senderLastSeen = Date.now();
    } else if (role === 'receiver') {
      room.receiverLastSeen = Date.now();
    }
    
    await setRoom(key, room);
    
    return res.status(200).json({ ok: true, timestamp: Date.now() });
  }

  res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');

  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }
  
  const clientIp = getClientIp(req);
  
  if (!checkRateLimit(clientIp)) {
    return res.status(429).json({ error: 'Too many requests. Max 30 rooms per minute per IP.' });
  }
  
  const { key } = req.body || {};
  
  if (key) {
    if (!isValidKey(key)) {
      return res.status(400).json({ error: 'Invalid key format' });
    }
    
    const room = await getRoom(key);
    const now = Date.now();
    
    if (!room || (now - room.createdAt > ROOM_TTL * 1000)) {
      await deleteRoom(key);
      return res.status(404).json({ error: 'Invalid or expired key' });
    }
    
    room.hasReceiver = true;
    room.receiverLastSeen = Date.now();
    await setRoom(key, room);
    
    return res.status(200).json({ ok: true });
  }
  
  let newKey;
  do {
    newKey = generateKey();
  } while (await roomExists(newKey));
  
  const room = {
    createdAt: Date.now(),
    hasReceiver: false,
    senderLastSeen: Date.now(),
    receiverLastSeen: null
  };
  
  await setRoom(newKey, room);
  
  return res.status(201).json({ key: newKey });
}
