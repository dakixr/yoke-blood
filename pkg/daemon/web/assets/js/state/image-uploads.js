const uploads = new Map();
const listeners = new Set();

export function imageUploadEntries(key) {
  return uploads.get(key) || [];
}

export function installImageUploads(key, next) {
  if (next.length) uploads.set(key, next);
  else uploads.delete(key);
  for (const listener of listeners) listener();
}

export function subscribeImageUploads(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function clearImageUploads(key) {
  installImageUploads(key, []);
}

export function clearSessionImageUploads() {
  for (const key of [...uploads.keys()]) {
    if (key.startsWith("session:")) clearImageUploads(key);
  }
}
