// Test data for the dev environment, copied from prod.
//
// scan  (read-only on prod): reads prod collections, tags, items and the Drive
//       folder tree that holds the item folders of the prod user, and writes
//       a plan to /data/seed/plan.json.
// apply (writes dev only):   recreates that folder tree, empty, under
//       "RetroCollections-test" in the dev user's Drive, adds a few sample
//       item folders with a placeholder Preview.jpg, and creates the same
//       collections, tags and those sample items in dev Firestore.
//
// Runs inside the container, which has Node 24, the dependencies and the
// service accounts:
//   docker exec -i -e SEED_MODE=scan  retrocollections-ai node --input-type=module - < scripts/seed-dev-from-prod.mjs
//   docker exec -i -e SEED_MODE=apply retrocollections-ai node --input-type=module - < scripts/seed-dev-from-prod.mjs
// Env: PROD_UID, DEV_UID (defaults below), SAMPLES_PER_FOLDER (default 2).
// apply is idempotent: what it created is recorded in /data/seed/state.json.

import { mkdir, readFile, writeFile } from 'node:fs/promises';

import { cert, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { FieldValue, getFirestore } from 'firebase-admin/firestore';
import sharp from 'sharp';

const MODE = process.env.SEED_MODE;
const PROD_UID = process.env.PROD_UID || '4I7n7SxdB9QOq511JyY0CrPBu183';
const DEV_UID = process.env.DEV_UID || 'rri6xlUjXNcT9Pr1opITtDVe3bu2';
const SAMPLES = Number(process.env.SAMPLES_PER_FOLDER || 2);
const TEST_ROOT = 'RetroCollections-test';
const SEED_DIR = '/data/seed';

const ENVS = {
  prod: {
    serviceAccount: '/secrets/firebase-service-account-prod.json',
    apiKey: 'AIzaSyCD8zIM4SOBkLIzzLpZuagq688BwXfohDg',
    backend: 'https://retro-collections.vercel.app/api',
  },
  dev: {
    serviceAccount: '/secrets/firebase-service-account-dev.json',
    apiKey: 'AIzaSyB4YnIk0kbBTKDiHOgXpVOaYIxLdchItzQ',
    backend: 'https://retro-collections-dev.vercel.app/api',
  },
};

const FOLDER_MIME = 'application/vnd.google-apps.folder';
const DRIVE = 'https://www.googleapis.com/drive/v3';

const apps = {};
const admin = async (env) => {
  apps[env] ??= initializeApp(
    { credential: cert(JSON.parse(await readFile(ENVS[env].serviceAccount, 'utf8'))) },
    env
  );
  return apps[env];
};

/** Drive access token for a user, from the website backend (like the app). */
const driveToken = async (env, uid) => {
  const custom = await getAuth(await admin(env)).createCustomToken(uid);
  const signIn = await fetch(
    `https://identitytoolkit.googleapis.com/v1/accounts:signInWithCustomToken?key=${ENVS[env].apiKey}`,
    { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: custom, returnSecureToken: true }) }
  ).then((response) => response.json());
  if (!signIn.idToken) throw new Error(`${env}: sign-in failed: ${JSON.stringify(signIn)}`);
  const body = await fetch(`${ENVS[env].backend}/drive-token`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${signIn.idToken}` },
  }).then((response) => response.json());
  if (!body.accessToken) throw new Error(`${env}: no Drive token: ${JSON.stringify(body)}`);
  return body.accessToken;
};

const driveClient = (token, { readOnly }) => async (url, init = {}) => {
  const method = (init.method || 'GET').toUpperCase();
  // Prod Drive holds the real photos: only reads are allowed there.
  if (readOnly && method !== 'GET') throw new Error(`Refusing ${method} on the read-only Drive.`);
  const response = await fetch(url, { ...init, headers: { ...init.headers, Authorization: `Bearer ${token}` } });
  if (!response.ok) throw new Error(`Drive ${response.status}: ${await response.text()}`);
  return response.json();
};

const dataFolder = async (db) => (await db.doc('main/config/public/runtime').get()).data()?.dataFolder || 'default';

// --- scan ------------------------------------------------------------------

const scan = async () => {
  const db = getFirestore(await admin('prod'));
  const base = `main/data/${await dataFolder(db)}`;
  const drive = driveClient(await driveToken('prod', PROD_UID), { readOnly: true });

  const collections = [];
  for (const visibility of ['public', 'private']) {
    const snap = await db.collection(`${base}/${visibility}/users/${PROD_UID}/collections`).get();
    for (const doc of snap.docs) {
      collections.push({ id: doc.id, name: doc.data().name, description: doc.data().description, visibility });
    }
  }
  const tagDocs = (await db.collection(`${base}/public/users/${PROD_UID}/tags`).get()).docs;
  const tags = tagDocs.map((doc) => doc.id);
  const tagStyles = Object.fromEntries(
    tagDocs.map((doc) => {
      const { style, order, priority } = doc.data();
      return [doc.id, { ...(style ? { style } : {}), ...(order !== undefined ? { order } : {}), ...(priority !== undefined ? { priority } : {}) }];
    })
  );
  const items = (await db.collectionGroup('items').where('userId', '==', PROD_UID).get()).docs
    .filter((doc) => doc.ref.path.startsWith(`${base}/`) && doc.ref.path.includes('/collections/'))
    .map((doc) => {
      const data = doc.data();
      return {
        id: doc.id,
        name: data.name,
        description: data.description || '',
        tags: data.tags || [],
        collectionId: data.collectionId,
        visibility: doc.ref.path.includes('/private/') ? 'private' : 'public',
        imageFolderId: data.metadata?.imageFolder?.id,
      };
    });

  // Folder tree: every ancestor of an item folder, up to My Drive.
  const meta = new Map();
  const getMeta = async (id) => {
    if (!meta.has(id)) {
      meta.set(id, await drive(`${DRIVE}/files/${encodeURIComponent(id)}?fields=id,name,mimeType,parents,trashed`).catch(() => null));
    }
    return meta.get(id);
  };
  const containers = new Map(); // id -> { id, name, parentId }
  let done = 0;
  for (const item of items) {
    done += 1;
    if (done % 50 === 0) console.error(`  ${done}/${items.length} items`);
    if (!item.imageFolderId) continue;
    const folder = await getMeta(item.imageFolderId);
    if (!folder || folder.trashed || !folder.parents?.length) continue;
    item.containerId = folder.parents[0];
    let current = folder.parents[0];
    for (let depth = 0; current && depth < 10 && !containers.has(current); depth += 1) {
      const entry = await getMeta(current);
      if (!entry || !entry.parents?.length) {
        // My Drive itself (no parents): the top of the tree.
        containers.set(current, { id: current, name: null, parentId: null });
        break;
      }
      containers.set(current, { id: current, name: entry.name, parentId: entry.parents[0] });
      current = entry.parents[0];
    }
  }

  const pathOf = (id) => {
    const names = [];
    for (let node = containers.get(id); node?.name; node = containers.get(node.parentId)) names.unshift(node.name);
    return names.join(' / ');
  };
  const folders = [...containers.values()]
    .filter((node) => node.name)
    .map((node) => ({
      ...node,
      path: pathOf(node.id),
      items: items.filter((item) => item.containerId === node.id).length,
    }))
    .sort((a, b) => a.path.localeCompare(b.path));

  await mkdir(SEED_DIR, { recursive: true });
  await writeFile(`${SEED_DIR}/plan.json`, JSON.stringify({ scannedAt: new Date().toISOString(), collections, tags, tagStyles, items, folders }, null, 2));

  console.log(`Collections: ${collections.length} | tags: ${tags.length} | items: ${items.length} (${items.filter((i) => i.containerId).length} with a Drive folder)`);
  console.log(`Folders that contain item folders, with their ancestors (${folders.length}):`);
  for (const folder of folders) console.log(`  ${folder.path}${folder.items ? `  [${folder.items} item]` : ''}`);
  console.log('Collections:');
  for (const collection of collections) console.log(`  ${collection.name}${collection.visibility === 'private' ? ' (private)' : ''}`);
};

// --- apply -----------------------------------------------------------------

const placeholder = async (title, index) => {
  const hue = [...title].reduce((sum, char) => sum + char.charCodeAt(0), index * 47) % 360;
  const escape = (text) => text.replace(/[<>&"]/g, (char) => `&#${char.charCodeAt(0)};`);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="600">
    <rect width="800" height="600" fill="hsl(${hue},45%,35%)"/>
    <rect x="40" y="40" width="720" height="520" fill="none" stroke="white" stroke-width="6" stroke-dasharray="20 14"/>
    <text x="400" y="290" font-family="sans-serif" font-size="34" fill="white" text-anchor="middle">${escape(title.slice(0, 40))}</text>
    <text x="400" y="350" font-family="sans-serif" font-size="24" fill="white" text-anchor="middle" opacity="0.8">TEST IMAGE</text>
  </svg>`;
  return sharp(Buffer.from(svg)).jpeg({ quality: 80 }).toBuffer();
};

const apply = async () => {
  const plan = JSON.parse(await readFile(`${SEED_DIR}/plan.json`, 'utf8'));
  const statePath = `${SEED_DIR}/state.json`;
  const state = JSON.parse(await readFile(statePath, 'utf8').catch(() => '{}'));
  state.folders ??= {};
  state.collections ??= {};
  state.items ??= {};
  const save = () => writeFile(statePath, JSON.stringify(state, null, 2));

  const token = await driveToken('dev', DEV_UID);
  const drive = driveClient(token, { readOnly: false });
  const db = getFirestore(await admin('dev'));
  const base = `main/data/${await dataFolder(db)}`;

  const createFolder = async (name, parentId) =>
    (await drive(`${DRIVE}/files?fields=id`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, mimeType: FOLDER_MIME, parents: [parentId] }),
    })).id;

  // 1. Folder tree under RetroCollections-test
  state.rootId ??= await createFolder(TEST_ROOT, 'root');
  await save();
  const byId = new Map(plan.folders.map((folder) => [folder.id, folder]));
  const ensure = async (prodId) => {
    if (state.folders[prodId]) return state.folders[prodId];
    const folder = byId.get(prodId);
    const parent = folder.parentId && byId.has(folder.parentId) ? await ensure(folder.parentId) : state.rootId;
    state.folders[prodId] = await createFolder(folder.name, parent);
    await save();
    return state.folders[prodId];
  };
  for (const folder of plan.folders) await ensure(folder.id);
  console.log(`Folders: ${Object.keys(state.folders).length} under ${TEST_ROOT}`);

  // 2. Collections and tags
  for (const collection of plan.collections) {
    if (state.collections[collection.id]) continue;
    const ref = await db.collection(`${base}/${collection.visibility}/users/${DEV_UID}/collections`).add({
      name: collection.name,
      nameLowercase: collection.name.trim().toLowerCase(),
      nameTokens: [...new Set(collection.name.trim().toLowerCase().split(/\s+/).filter(Boolean))],
      ...(collection.description ? { description: collection.description } : {}),
      tags: [],
      userId: DEV_UID,
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    });
    state.collections[collection.id] = { id: ref.id, visibility: collection.visibility };
    await save();
  }
  const tagsPath = `${base}/public/users/${DEV_UID}/tags`;
  const batch = db.batch();
  for (const tag of plan.tags) {
    batch.set(
      db.doc(`${tagsPath}/${tag}`),
      { createdAt: FieldValue.serverTimestamp(), ...(plan.tagStyles?.[tag] ?? {}) },
      { merge: true }
    );
  }
  await batch.commit();
  console.log(`Collections: ${Object.keys(state.collections).length} | tags: ${plan.tags.length}`);

  // 3. Sample items with a placeholder photo
  const samples = [];
  for (const folder of plan.folders) {
    samples.push(...plan.items.filter((item) => item.containerId === folder.id && state.collections[item.collectionId]).slice(0, SAMPLES));
  }
  for (const [index, item] of samples.entries()) {
    if (state.items[item.id]) continue;
    const folderId = await createFolder(item.name, state.folders[item.containerId]);
    const boundary = `seed${Date.now()}`;
    const body = Buffer.concat([
      Buffer.from(`--${boundary}\r\nContent-Type: application/json\r\n\r\n${JSON.stringify({ name: 'Preview.jpg', parents: [folderId] })}\r\n--${boundary}\r\nContent-Type: image/jpeg\r\n\r\n`),
      await placeholder(item.name, index),
      Buffer.from(`\r\n--${boundary}--`),
    ]);
    const preview = await drive('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name', {
      method: 'POST',
      headers: { 'Content-Type': `multipart/related; boundary=${boundary}` },
      body,
    });
    const collection = state.collections[item.collectionId];
    const ref = await db.collection(`${base}/${collection.visibility}/users/${DEV_UID}/collections/${collection.id}/items`).add({
      name: item.name,
      nameLowercase: item.name.trim().toLowerCase(),
      nameTokens: [...new Set(item.name.trim().toLowerCase().split(/\s+/).filter(Boolean))],
      ...(item.description ? { description: item.description } : {}),
      tags: item.tags,
      userId: DEV_UID,
      collectionId: collection.id,
      isPublic: collection.visibility === 'public',
      metadata: {
        imageFolder: { id: folderId, name: item.name },
        previewImage: { id: preview.id, name: preview.name, mimeType: 'image/jpeg' },
      },
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    });
    state.items[item.id] = { itemId: ref.id, folderId };
    await save();
  }
  console.log(`Sample items: ${Object.keys(state.items).length}`);
  console.log(`Drive folder: ${TEST_ROOT} (id ${state.rootId}) in the dev user's My Drive`);
};

if (MODE === 'scan') await scan();
else if (MODE === 'apply') await apply();
else {
  console.error('Set SEED_MODE=scan or SEED_MODE=apply.');
  process.exit(2);
}
process.exit(0);
