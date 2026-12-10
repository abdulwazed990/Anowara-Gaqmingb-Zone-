import { deleteApp, initializeApp, type FirebaseApp } from 'firebase/app';
import { GoogleAuthProvider, getAuth, type Auth } from 'firebase/auth';
import {
  doc,
  getDocFromServer,
  getFirestore,
  initializeFirestore,
  memoryLocalCache,
  persistentLocalCache,
  persistentMultipleTabManager,
  type Firestore,
} from 'firebase/firestore';
import firebaseConfig from '../../firebase-applet-config.json';

function createPersistentFirestore(targetApp: FirebaseApp, databaseId: string): Firestore {
  try {
    return initializeFirestore(
      targetApp,
      {
        localCache: persistentLocalCache({
          tabManager: persistentMultipleTabManager(),
        }),
      },
      databaseId
    );
  } catch {
    try {
      return initializeFirestore(
        targetApp,
        { localCache: memoryLocalCache() },
        databaseId
      );
    } catch {
      return getFirestore(targetApp, databaseId);
    }
  }
}

// Primary Firebase instance strictly for Public Storefront & Staff/Admin Username-Password Auth
const app = initializeApp(firebaseConfig);
export const db = createPersistentFirestore(app, firebaseConfig.firestoreDatabaseId);
export const auth = getAuth(app);

// Isolated Firebase instance strictly for Customer Membership Google Sign-In
// Prevents Customer Gmail logins from ever touching or authenticating the Admin/POS session.
const memberApp = initializeApp(firebaseConfig, 'member-portal');
export const memberDb = createPersistentFirestore(memberApp, firebaseConfig.firestoreDatabaseId);
export const memberAuth = getAuth(memberApp);

export const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: 'select_account' });

export const STAFF_AUTH_DOMAIN = 'staff.anowaragaming.local';
export const FIREBASE_CONSOLE_PROVIDERS_URL = `https://console.firebase.google.com/project/${firebaseConfig.projectId}/authentication/providers`;

export function createSecondaryStaffProvisioningApp() {
  const appName = `staff-provision-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const tempApp = initializeApp(firebaseConfig, appName);
  return {
    tempApp,
    tempAuth: getAuth(tempApp),
    cleanup: async () => {
      try {
        await deleteApp(tempApp);
      } catch {
        // Ignore cleanup failures
      }
    },
  };
}

export function toStaffAuthEmail(usernameOrEmail: string): string {
  const raw = usernameOrEmail.trim().toLowerCase();
  if (!raw) return '';
  if (raw.includes('@')) {
    if (raw.endsWith(`@${STAFF_AUTH_DOMAIN}`)) {
      const handle = raw.slice(0, -(STAFF_AUTH_DOMAIN.length + 1)).replace(/[^a-z0-9_.-]/g, '');
      return handle.length >= 2 ? `${handle}@${STAFF_AUTH_DOMAIN}` : '';
    }
    return '';
  }
  const clean = raw.replace(/[^a-z0-9_.-]/g, '');
  if (clean.length < 2) return '';
  return `${clean}@${STAFF_AUTH_DOMAIN}`;
}

export function extractDisplayUsername(usernameOrEmail: string): string {
  const clean = (usernameOrEmail || '').trim().toLowerCase();
  if (clean.endsWith(`@${STAFF_AUTH_DOMAIN}`)) {
    return clean.slice(0, -(STAFF_AUTH_DOMAIN.length + 1));
  }
  return clean;
}

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

function throwStructuredFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null,
  authInstance: Auth
): never {
  const user = authInstance.currentUser;
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: user?.uid,
      email: user?.email,
      emailVerified: user?.emailVerified,
      isAnonymous: user?.isAnonymous,
      tenantId: user?.tenantId,
      providerInfo:
        user?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  throwStructuredFirestoreError(error, operationType, path, auth);
}

export function handleMemberFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  throwStructuredFirestoreError(error, operationType, path, memberAuth);
}

export async function testConnection(): Promise<void> {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
    }
  }
}

void testConnection();
