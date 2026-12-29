import { initializeApp, getApps, getApp } from 'firebase/app';
import { getAuth } from 'firebase/auth';
import { 
  initializeFirestore, 
  getFirestore,
  persistentLocalCache,
  persistentMultipleTabManager,
  memoryLocalCache,
  enableNetwork,
  Firestore
} from 'firebase/firestore';
import firebaseConfig from '../../firebase-applet-config.json';

console.log("Firebase: Initializing with config for project:", firebaseConfig.projectId);

// Attempt to clean up any corrupted IndexedDB databases if needed
if (typeof window !== 'undefined' && window.indexedDB) {
  window.addEventListener('error', (event) => {
    if (event?.message && event.message.includes('refusing to open IndexedDB database')) {
      console.warn('Firebase: Caught IndexedDB corruption error, resetting local storage cache.');
      try {
        if (window.indexedDB.databases) {
          window.indexedDB.databases().then((dbs) => {
            dbs.forEach((dbInfo) => {
              if (dbInfo.name && dbInfo.name.startsWith('firestore')) {
                window.indexedDB.deleteDatabase(dbInfo.name);
              }
            });
          }).catch(() => {});
        }
      } catch {
        // Ignore fallback errors
      }
    }
  });
}

// Initialize Firebase App
const app = getApps().length > 0 ? getApp() : initializeApp(firebaseConfig);

// Initialize Firestore with robust multi-tab persistent cache for offline persistence and minimal read operations
let firestoreDb: Firestore;
const databaseId = firebaseConfig.firestoreDatabaseId || '(default)';

try {
  firestoreDb = initializeFirestore(app, {
    localCache: persistentLocalCache({
      tabManager: persistentMultipleTabManager()
    }),
    experimentalAutoDetectLongPolling: true,
  }, databaseId);
} catch (err) {
  console.warn("Firestore: Persistent cache initialization failed, falling back to memory cache:", err);
  try {
    firestoreDb = initializeFirestore(app, {
      localCache: memoryLocalCache(),
      experimentalAutoDetectLongPolling: true,
    }, databaseId);
  } catch {
    // If already initialized or fails, retrieve default instance
    firestoreDb = getFirestore(app, databaseId);
  }
}

// Automatically reconnect Firestore network when device reconnects.
// persistentMultipleTabManager() manages multi-tab IndexedDB leases natively;
// calling terminate() on pagehide can prematurely kill live connections in iframes/reloads.
if (typeof window !== 'undefined') {
  window.addEventListener('online', () => {
    console.log('Firebase: Browser is online, reconnecting Firestore network.');
    enableNetwork(firestoreDb).catch(() => {});
  });
}

export const db = firestoreDb;

// Initialize Auth
export const auth = getAuth(app);

export default app;

