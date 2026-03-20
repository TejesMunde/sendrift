const BASE_URL = typeof window !== 'undefined' 
  ? (window.location.origin || 'http://localhost:5173')
  : 'http://localhost:5173';

const POLL_INTERVAL = 500;

let currentRoomKey = null;
let eventHandlers = {};
let pollTimer = null;
let roomStatusPollTimer = null;
let lastSignalTimestamp = 0;
let hasReceiverDetected = false;

async function pollRoomStatus() {
  if (!currentRoomKey || hasReceiverDetected) return;

  try {
    const response = await fetch(`${BASE_URL}/api/rooms/${currentRoomKey}`, {
      method: 'GET',
      headers: { 'Content-Type': 'application/json' }
    });

    if (!response.ok) {
      return;
    }

    const room = await response.json();

    if (room.hasReceiver) {
      hasReceiverDetected = true;
      stopRoomStatusPolling();
      
      if (eventHandlers['receiver-joined']) {
        eventHandlers['receiver-joined']({ key: currentRoomKey });
      }

      startPolling();
    }
  } catch (error) {
  }
}

function startRoomStatusPolling() {
  if (roomStatusPollTimer) {
    clearInterval(roomStatusPollTimer);
  }
  hasReceiverDetected = false;
  roomStatusPollTimer = setInterval(pollRoomStatus, POLL_INTERVAL);
}

function stopRoomStatusPolling() {
  if (roomStatusPollTimer) {
    clearInterval(roomStatusPollTimer);
    roomStatusPollTimer = null;
  }
}

async function pollSignals() {
  if (!currentRoomKey) return;

  try {
    const url = new URL(`${BASE_URL}/api/signal/${currentRoomKey}`);
    url.searchParams.set('since', lastSignalTimestamp);

    const response = await fetch(url.toString(), {
      method: 'GET',
      headers: { 'Content-Type': 'application/json' }
    });

    if (!response.ok) {
      return;
    }

    const data = await response.json();
    
    if (data.signals && Array.isArray(data.signals)) {
      for (const signal of data.signals) {
        if (signal.timestamp > lastSignalTimestamp) {
          lastSignalTimestamp = signal.timestamp;
        }

        if (eventHandlers['signal']) {
          eventHandlers['signal'](signal);
        }
      }
    }
  } catch (error) {
  }
}

function startPolling() {
  if (pollTimer) {
    clearInterval(pollTimer);
  }
  pollTimer = setInterval(pollSignals, POLL_INTERVAL);
}

function stopPolling() {
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
}

export function connectSocket() {
  currentRoomKey = null;
  eventHandlers = {};
  lastSignalTimestamp = 0;

  return {
    emit(event, data, callback) {
      switch (event) {
        case 'create-room': {
          fetch(`${BASE_URL}/api/rooms`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(data)
          })
            .then(res => res.json())
            .then(result => {
              if (result.key) {
                currentRoomKey = result.key;
                startRoomStatusPolling();
              }
              if (callback) callback(result);
            })
            .catch(err => {
              if (callback) callback({ error: err.message });
            });
          break;
        }

        case 'join-room': {
          const key = data.key;
          fetch(`${BASE_URL}/api/rooms`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ key })
          })
            .then(res => res.json())
            .then(result => {
              if (result.ok) {
                currentRoomKey = key;
                lastSignalTimestamp = 0;
                startPolling();
              }
              if (callback) callback(result);
            })
            .catch(err => {
              if (callback) callback({ error: err.message });
            });
          break;
        }

        case 'signal': {
          if (!currentRoomKey) {
            if (callback) callback({ error: 'Not connected to a room' });
            return;
          }

          fetch(`${BASE_URL}/api/signal/${currentRoomKey}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(data)
          })
            .then(res => res.json())
            .then(result => {
              if (callback) callback(result);
            })
            .catch(err => {
              if (callback) callback({ error: err.message });
            });
          break;
        }

        case 'transfer-complete': {
          if (!currentRoomKey) {
            if (callback) callback({ error: 'Not connected to a room' });
            return;
          }

          fetch(`${BASE_URL}/api/rooms/${currentRoomKey}`, {
            method: 'DELETE',
            headers: { 'Content-Type': 'application/json' }
          })
            .then(res => res.json())
            .then(result => {
              if (callback) callback(result);
            })
            .catch(err => {
              if (callback) callback({ error: err.message });
            });
          break;
        }

        default:
          if (callback) callback({ error: `Unknown event: ${event}` });
      }
    },

    on(event, callback) {
      eventHandlers[event] = callback;
    },

    disconnect() {
      stopPolling();
      stopRoomStatusPolling();
      currentRoomKey = null;
      eventHandlers = {};
      lastSignalTimestamp = 0;
      hasReceiverDetected = false;
    }
  };
}
