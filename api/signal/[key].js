import { getRoom, setRoom, getNewSignals, addSignal, ROOM_TTL } from '../utils/storage.js';

const POLL_TIMEOUT = 5000;

function isValidKey(key) {
  return /^\d{6}$/.test(key);
}

async function getRoomWithExpiry(key) {
  const room = await getRoom(key);
  if (!room) return null;
  
  const now = Date.now();
  if (now - room.createdAt > ROOM_TTL * 1000) {
    return null;
  }
  
  return room;
}

async function waitForSignals(key, since, timeout) {
  return new Promise((resolve) => {
    const startTime = Date.now();
    const checkInterval = 100;
    
    const check = async () => {
      const newSignals = await getNewSignals(key, since);
      
      if (newSignals.length > 0 || (Date.now() - startTime) >= timeout) {
        resolve(newSignals);
        return;
      }
      
      setTimeout(check, checkInterval);
    };
    
    setTimeout(check, checkInterval);
  });
}

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');

  const { key } = req.query || {};
  
  if (!key || !isValidKey(key)) {
    return res.status(400).json({ error: ' Invalid key' });
  }
  
  const room = await getRoomWithExpiry(key);
  if (!room) {
    return res.status(404).json({ error: 'Room not found or expired' });
  }
  
  if (req.method === 'GET') {
    const since = parseInt(req.query.since, 10) || 0;
    
    const signals = await waitForSignals(key, since, POLL_TIMEOUT);
    
    return res.status(200).json({ signals });
  }
  
  if (req.method === 'POST') {
    const { type, ...data } = req.body || {};
    
    const validTypes = ['offer', 'answer', 'candidate', 'pubkey'];
    if (!type || !validTypes.includes(type)) {
      return res.status(400).json({ error: 'Invalid signal type' });
    }
    
    if (type === 'pubkey') {
      room.hasReceiver = true;
      await setRoom(key, room);
    }
    
    const signal = {
      type,
      ...data,
      timestamp: Date.now()
    };
    
    await addSignal(key, signal);
    
    return res.status(201).json({ ok: true });
  }
  
  return res.status(405).json({ error: 'Method not allowed' });
}
