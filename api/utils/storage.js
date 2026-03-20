import { Redis } from '@upstash/redis';

const ROOM_TTL = 600; // 10 minutes in seconds

// Initialize Redis client (will be null if env vars not set)
const redis = (process.env.UPSTASH_REDIS_REST_URL && process.env.UPSTASH_REDIS_REST_TOKEN)
  ? new Redis({
      url: process.env.UPSTASH_REDIS_REST_URL,
      token: process.env.UPSTASH_REDIS_REST_TOKEN,
    })
  : null;

// Fallback in-memory storage for local development
const inMemoryRooms = new Map();
const inMemorySignals = new Map();

function isRedisConfigured() {
  return redis !== null;
}

export { ROOM_TTL };

export async function getRoom(key) {
  if (isRedisConfigured()) {
    try {
      const room = await redis.hgetall(`room:${key}`);
      return room || null;
    } catch (e) {
      console.error('Redis getRoom error:', e);
    }
  }
  return inMemoryRooms.get(key) || null;
}

export async function setRoom(key, room) {
  if (isRedisConfigured()) {
    try {
      await redis.hset(`room:${key}`, room);
      await redis.expire(`room:${key}`, ROOM_TTL);
      return;
    } catch (e) {
      console.error('Redis setRoom error:', e);
    }
  }
  inMemoryRooms.set(key, room);
}

export async function deleteRoom(key) {
  if (isRedisConfigured()) {
    try {
      await redis.del(`room:${key}`);
      await redis.del(`signals:${key}`);
      return;
    } catch (e) {
      console.error('Redis deleteRoom error:', e);
    }
  }
  inMemoryRooms.delete(key);
  inMemorySignals.delete(key);
}

export async function roomExists(key) {
  if (isRedisConfigured()) {
    try {
      return await redis.exists(`room:${key}`);
    } catch (e) {
      console.error('Redis roomExists error:', e);
    }
  }
  return inMemoryRooms.has(key);
}

export async function getSignals(key) {
  if (isRedisConfigured()) {
    try {
      const signals = await redis.lrange(`signals:${key}`, 0, -1);
      return signals || [];
    } catch (e) {
      console.error('Redis getSignals error:', e);
    }
  }
  return inMemorySignals.get(key) || [];
}

export async function addSignal(key, signal) {
  if (isRedisConfigured()) {
    try {
      await redis.rpush(`signals:${key}`, signal);
      await redis.expire(`signals:${key}`, ROOM_TTL);
      return;
    } catch (e) {
      console.error('Redis addSignal error:', e);
    }
  }
  const signals = inMemorySignals.get(key) || [];
  signals.push(signal);
  inMemorySignals.set(key, signals);
}

export async function getNewSignals(key, since) {
  const signals = await getSignals(key);
  return signals.filter(s => s.timestamp > since);
}
