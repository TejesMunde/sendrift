import { getRoom, deleteRoom, roomExists, ROOM_TTL } from '../utils/storage.js';

function isValidKey(key) {
  return /^\d{6}$/.test(key);
}

async function getRoomWithExpiry(key) {
  const room = await getRoom(key);
  if (!room) return null;
  
  const now = Date.now();
  if (now - room.createdAt > ROOM_TTL * 1000) {
    await deleteRoom(key);
    return null;
  }
  
  return room;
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
    return res.status(400).json({ error: 'Invalid key' });
  }
  
  if (req.method === 'GET') {
    const room = await getRoomWithExpiry(key);
    
    if (!room) {
      return res.status(404).json({ exists: false });
    }
    
    return res.status(200).json({
      exists: true,
      hasReceiver: room.hasReceiver || false
    });
  }
  
  if (req.method === 'DELETE') {
    const existed = await roomExists(key);
    await deleteRoom(key);
    
    return res.status(200).json({ deleted: existed });
  }
  
  return res.status(405).json({ error: 'Method not allowed' });
}