import * as SecureStore from 'expo-secure-store';

// expo-secure-store saves values in the iOS Keychain / Android Keystore, which
// are encrypted by the OS (unlike AsyncStorage, a plain unencrypted file).
// SecureStore values over 2048 bytes can be rejected and a Supabase session
// is usually bigger, so each value is split across several keys.

// 600 UTF-16 code units is at most 1800 bytes of UTF-8, safely under the limit.
const CHUNK_SIZE = 600;

const countKey = (key: string) => `${key}.chunks`;
const chunkKey = (key: string, index: number) => `${key}.${index}`;

function splitIntoChunks(value: string): string[] {
  const chunks: string[] = [];
  let start = 0;
  while (start < value.length) {
    let end = Math.min(start + CHUNK_SIZE, value.length);
    // Don't split an emoji (surrogate pair) across two chunks.
    const last = value.charCodeAt(end - 1);
    if (end < value.length && last >= 0xd800 && last <= 0xdbff) end -= 1;
    chunks.push(value.slice(start, end));
    start = end;
  }
  return chunks;
}

async function getChunkCount(key: string): Promise<number> {
  const count = await SecureStore.getItemAsync(countKey(key));
  return count ? Number(count) : 0;
}

async function deleteChunks(key: string, from: number, to: number): Promise<void> {
  for (let i = from; i < to; i++) {
    await SecureStore.deleteItemAsync(chunkKey(key, i));
  }
}

// Reads are slow: every chunk is decrypted by the Android Keystore (hardware,
// one operation at a time), and supabase-js reads the session before EVERY
// request. A screen that loaded 20 things queued ~150 decryptions, and a tap
// then waited behind them for many seconds. So each value is read from the
// store once and then served from memory. Every write goes through this
// adapter, so memory and store can't disagree. (The values are in memory while
// the app uses them anyway.)
const memory = new Map<string, string | null>();
/** One store read per key at a time; concurrent callers share it. */
const reads = new Map<string, Promise<string | null>>();
/** Bumped on every write, so a read that started before it can't cache an old value. */
const versions = new Map<string, number>();
/** Writes to one key run one after another (chunks of two writes never mix). */
const writes = new Map<string, Promise<unknown>>();

async function readFromStore(key: string): Promise<string | null> {
  const count = await getChunkCount(key);
  if (count === 0) return null;

  const chunks: string[] = [];
  for (let i = 0; i < count; i++) {
    const chunk = await SecureStore.getItemAsync(chunkKey(key, i));
    if (chunk === null) return null; // partially written value: treat as signed out
    chunks.push(chunk);
  }
  return chunks.join('');
}

async function writeToStore(key: string, value: string): Promise<void> {
  const previousCount = await getChunkCount(key);
  const chunks = splitIntoChunks(value);

  for (const [i, chunk] of chunks.entries()) {
    await SecureStore.setItemAsync(chunkKey(key, i), chunk);
  }
  await SecureStore.setItemAsync(countKey(key), String(chunks.length));
  await deleteChunks(key, chunks.length, previousCount);
}

async function removeFromStore(key: string): Promise<void> {
  const count = await getChunkCount(key);
  await SecureStore.deleteItemAsync(countKey(key));
  await deleteChunks(key, 0, count);
}

/** Runs `write` after any earlier write to `key`, with memory showing `value` at once. */
function queueWrite(key: string, value: string | null, write: () => Promise<void>): Promise<void> {
  versions.set(key, (versions.get(key) ?? 0) + 1);
  memory.set(key, value);
  const run = (writes.get(key) ?? Promise.resolve())
    .catch(() => undefined)
    .then(write)
    .catch((error: unknown) => {
      // The store may now hold anything: read it again next time.
      memory.delete(key);
      throw error;
    });
  writes.set(key, run);
  void run
    .finally(() => {
      if (writes.get(key) === run) writes.delete(key);
    })
    .catch(() => undefined);
  return run;
}

/** Storage adapter matching the interface supabase-js expects for `auth.storage`. */
export const secureStorage = {
  getItem(key: string): Promise<string | null> {
    if (memory.has(key)) return Promise.resolve(memory.get(key) ?? null);
    const pending = reads.get(key);
    if (pending) return pending;

    const version = versions.get(key) ?? 0;
    const read = readFromStore(key)
      .then((value) => {
        if ((versions.get(key) ?? 0) === version) memory.set(key, value);
        return memory.has(key) ? (memory.get(key) ?? null) : value;
      })
      .finally(() => reads.delete(key));
    reads.set(key, read);
    return read;
  },

  setItem(key: string, value: string): Promise<void> {
    return queueWrite(key, value, () => writeToStore(key, value));
  },

  removeItem(key: string): Promise<void> {
    return queueWrite(key, null, () => removeFromStore(key));
  },
};
