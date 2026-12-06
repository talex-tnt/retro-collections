/*
 * Photo upload queue. Each photo is uploaded on its own (two at a time) as
 * soon as it's picked, with progress. Failed uploads are retried a few times,
 * then wait for "Riprova" or "Elimina". Pending photos are kept in IndexedDB,
 * so a reload (common on iPhone) resumes them.
 */

export type UploadStatus = 'queued' | 'uploading' | 'failed';

export interface UploadJob {
  id: string;
  draftId: string;
  name: string;
  size: number;
  blob: Blob;
  status: UploadStatus;
  progress: number;
  attempts: number;
  error?: string;
  createdAt: number;
}

const DB_NAME = 'retrocollections-ai';
const STORE = 'uploads';
const CONCURRENCY = 2;
const AUTO_RETRIES = 3;

const jobs = new Map<string, UploadJob>();
const listeners = new Set<() => void>();
let snapshot: UploadJob[] = [];

const notify = () => {
  snapshot = [...jobs.values()].sort((a, b) => a.createdAt - b.createdAt);
  listeners.forEach((listener) => listener());
};

export const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
export const getJobs = () => snapshot;

// --- IndexedDB (plain API: the page is served over http, no extra deps) ----

let dbPromise: Promise<IDBDatabase | null> | null = null;
const openDb = () => {
  dbPromise ??= new Promise((resolve) => {
    try {
      const request = indexedDB.open(DB_NAME, 1);
      request.onupgradeneeded = () => request.result.createObjectStore(STORE, { keyPath: 'id' });
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return dbPromise;
};

const persist = async (job: UploadJob | null, deleteId?: string) => {
  const db = await openDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    const tx = db.transaction(STORE, 'readwrite');
    if (job) {
      const { progress: _progress, ...stored } = job;
      tx.objectStore(STORE).put({ ...stored, status: job.status === 'uploading' ? 'queued' : job.status, progress: 0 });
    }
    if (deleteId) tx.objectStore(STORE).delete(deleteId);
    tx.oncomplete = () => resolve();
    tx.onerror = () => resolve();
  });
};

const restore = async () => {
  const db = await openDb();
  if (!db) return;
  const stored = await new Promise<UploadJob[]>((resolve) => {
    const request = db.transaction(STORE).objectStore(STORE).getAll();
    request.onsuccess = () => resolve(request.result as UploadJob[]);
    request.onerror = () => resolve([]);
  });
  for (const job of stored) {
    if (!jobs.has(job.id)) jobs.set(job.id, { ...job, progress: 0 });
  }
  notify();
  pump();
};

// --- Uploading ---------------------------------------------------------------

const newId = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

const send = (job: UploadJob) =>
  new Promise<void>((resolve, reject) => {
    const form = new FormData();
    form.append('photos', job.blob, job.name);
    const request = new XMLHttpRequest();
    request.open('POST', `/api/drafts/${job.draftId}/photos`);
    request.upload.onprogress = (event) => {
      if (!event.lengthComputable) return;
      job.progress = Math.round((event.loaded / event.total) * 100);
      notify();
    };
    request.onload = () => {
      if (request.status >= 200 && request.status < 300) return resolve();
      let message = `Errore ${request.status}`;
      try {
        message = JSON.parse(request.responseText).error || message;
      } catch {
        // keep the status
      }
      const error = new Error(message) as Error & { permanent?: boolean };
      // Draft gone or already saved, bad photo, disk full: retrying won't help.
      error.permanent = [400, 404, 409, 413, 507].includes(request.status);
      reject(error);
    };
    request.onerror = () => reject(new Error('Rete non raggiungibile'));
    request.ontimeout = () => reject(new Error('Tempo scaduto'));
    request.timeout = 5 * 60 * 1000;
    request.send(form);
  });

let active = 0;
const waiters = new Set<() => void>();

const pump = () => {
  while (active < CONCURRENCY) {
    const next = snapshot.find((job) => job.status === 'queued');
    if (!next) break;
    active += 1;
    next.status = 'uploading';
    next.progress = 0;
    notify();
    void send(next)
      .then(async () => {
        jobs.delete(next.id);
        await persist(null, next.id);
      })
      .catch(async (error: Error & { permanent?: boolean }) => {
        next.attempts += 1;
        next.error = error.message;
        if (!error.permanent && next.attempts < AUTO_RETRIES) {
          next.status = 'queued';
          await new Promise((resolve) => setTimeout(resolve, 2000 * next.attempts));
        } else {
          next.status = 'failed';
        }
        await persist(next);
      })
      .finally(() => {
        active -= 1;
        notify();
        waiters.forEach((wake) => wake());
        pump();
      });
  }
};

export const enqueue = async (draftId: string, files: File[]) => {
  for (const file of files) {
    const job: UploadJob = {
      id: newId(),
      draftId,
      name: file.name || 'foto.jpg',
      size: file.size,
      blob: file,
      status: 'queued',
      progress: 0,
      attempts: 0,
      createdAt: Date.now(),
    };
    jobs.set(job.id, job);
    await persist(job);
  }
  notify();
  pump();
};

export const retry = (id: string) => {
  const job = jobs.get(id);
  if (!job || job.status !== 'failed') return;
  job.status = 'queued';
  job.attempts = 0;
  job.error = undefined;
  notify();
  void persist(job);
  pump();
};

export const remove = (id: string) => {
  const job = jobs.get(id);
  if (!job || job.status === 'uploading') return;
  jobs.delete(id);
  notify();
  void persist(null, id);
};

/** Removes every pending upload of a draft (e.g. when it's deleted). */
export const removeDraftJobs = (draftId: string) => {
  for (const job of [...jobs.values()]) {
    if (job.draftId === draftId && job.status !== 'uploading') remove(job.id);
  }
};

export const jobsOf = (draftId: string) => snapshot.filter((job) => job.draftId === draftId);

/** Resolves when the draft has nothing queued or uploading (failed ones don't count). */
export const waitForDraft = (draftId: string) =>
  new Promise<void>((resolve) => {
    const check = () => {
      if (!jobsOf(draftId).some((job) => job.status !== 'failed')) {
        waiters.delete(check);
        resolve();
      }
    };
    waiters.add(check);
    check();
  });

void restore();
