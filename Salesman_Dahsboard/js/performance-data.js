import {
  collection,
  doc,
  getDoc,
  getDocs,
  limit,
  orderBy,
  query,
  where
} from 'https://www.gstatic.com/firebasejs/12.19.0/firebase-firestore.js';

import { auth, db } from './firebase.js';

const ADMIN_COLLECTION = 'admins';
const SALESMAN_AUTH_COLLECTION = 'salesman_auth';
const PERFORMANCE_COLLECTION = 'daily_performance';

export class DashboardAccessError extends Error {
  constructor(message, code = 'dashboard/access-denied') {
    super(message);
    this.name = 'DashboardAccessError';
    this.code = code;
  }
}

function requireCurrentIdentity() {
  const user = auth.currentUser;
  if (
    !user ||
    typeof user.uid !== 'string' ||
    !user.uid ||
    typeof user.email !== 'string' ||
    !user.email.trim() ||
    user.emailVerified !== true
  ) {
    throw new DashboardAccessError('A signed-in, verified Google account is required.');
  }

  if (auth.currentUser !== user) {
    throw new DashboardAccessError('The signed-in account changed. Please try again.');
  }

  return { user, email: user.email.trim().toLowerCase() };
}

async function requireActiveAdmin(user, email) {
  const access = await resolveDashboardRole();
  if (
    auth.currentUser !== user ||
    access.role !== 'Admin' ||
    access.uid !== user.uid ||
    access.email !== email
  ) {
    throw new DashboardAccessError('This account is not authorized for the Admin Dashboard.');
  }
}

export async function resolveDashboardRole() {
  const { user, email } = requireCurrentIdentity();
  const [adminSnapshot, salesmanAuthSnapshot] = await Promise.all([
    getDoc(doc(db, ADMIN_COLLECTION, user.uid)),
    getDoc(doc(db, SALESMAN_AUTH_COLLECTION, user.uid))
  ]);

  if (auth.currentUser !== user) {
    throw new DashboardAccessError('The signed-in account changed. Please try again.');
  }

  if (adminSnapshot.exists() && salesmanAuthSnapshot.exists()) {
    throw new DashboardAccessError('This account has conflicting dashboard role records. Contact an administrator.');
  }

  if (adminSnapshot.exists()) {
    const admin = adminSnapshot.data();
    if (
      admin.Role !== 'Admin' ||
      admin.Status !== 'Active' ||
      typeof admin.Email_ID !== 'string' ||
      admin.Email_ID.trim().toLowerCase() !== email
    ) {
      throw new DashboardAccessError('This account is not authorized for the Admin Dashboard.');
    }
    return { role: 'Admin', uid: user.uid, email };
  }

  if (salesmanAuthSnapshot.exists()) {
    const mapping = salesmanAuthSnapshot.data();
    if (
      mapping.Role !== 'Salesman' ||
      mapping.Account_Status !== 'Active' ||
      typeof mapping.Salesman_Key !== 'string' ||
      !mapping.Salesman_Key.trim()
    ) {
      throw new DashboardAccessError('This account is not authorized for the Salesman Dashboard.');
    }
    return { role: 'Salesman', uid: user.uid, salesmanKey: mapping.Salesman_Key };
  }

  throw new DashboardAccessError('No active dashboard role is assigned to this account.');
}

function toPerformanceRecord(documentSnapshot) {
  const record = documentSnapshot.data();
  const missingFields = EXCEL_FIELDS.filter(
    (field) => !Object.prototype.hasOwnProperty.call(record, field)
  );

  if (missingFields.length) {
    throw new Error('A Firestore performance document is missing required source fields.');
  }
  if (record.Salesman_Key !== documentSnapshot.id) {
    throw new Error('A Firestore performance document ID does not match its Salesman_Key.');
  }

  return record;
}

const EXCEL_FIELDS = [
  'Distributor_Code', 'Distributor_Name', 'Salesman_Key', 'Salesman_Code', 'Salesman_Name', 'Email_ID',
  'Target_Pharma', 'Target_Pl', 'Target_Zenvito',
  'Achievement_Pharma', 'Achievement_Pl', 'Achievement_Zenvito',
  'Achievement_Pharma_%', 'Achievement_Pl_%', 'Achievement_Zenvito_%',
  'UOB_Pharma', 'UOB_Pl', 'UOB_Zenvito',
  'New_UOB_Pharma', 'New_UOB_Pl', 'New_UOB_Zenvito'
];

export async function loadAdminPerformance() {
  const { user, email } = requireCurrentIdentity();
  await requireActiveAdmin(user, email);
  if (auth.currentUser !== user) {
    throw new DashboardAccessError('The signed-in account changed. Please try again.');
  }

  const snapshot = await getDocs(
    collection(db, PERFORMANCE_COLLECTION)
  );
  if (auth.currentUser !== user) {
    throw new DashboardAccessError('The signed-in account changed. Please try again.');
  }

  return snapshot.docs.map(toPerformanceRecord);
}

export async function verifyAdminAccess() {
  const { user, email } = requireCurrentIdentity();
  await requireActiveAdmin(user, email);
  if (auth.currentUser !== user) {
    throw new DashboardAccessError('The signed-in account changed. Please try again.');
  }
  return true;
}

export async function loadAdminSyncHistory(maxRecords = 20) {
  const { user, email } = requireCurrentIdentity();
  await requireActiveAdmin(user, email);

  const snapshot = await getDocs(
    query(
      collection(db, 'sync_history'),
      orderBy('Last_Sync_Date', 'desc'),
      limit(Math.max(1, Math.min(Number(maxRecords) || 20, 50)))
    )
  );

  return snapshot.docs.map((documentSnapshot) => ({
    id: documentSnapshot.id,
    ...documentSnapshot.data()
  }));
}

export async function resolveActiveSalesmanMapping() {
  const access = await resolveDashboardRole();
  if (access.role !== 'Salesman') {
    throw new DashboardAccessError('This account is not authorized for the Salesman Dashboard.');
  }
  return access;
}

export async function loadSalesmanPerformance() {
  const access = await resolveActiveSalesmanMapping();

  // The trusted UID mapping supplies the existing Salesman_Key document ID.
  const performanceSnapshot = await getDoc(
    doc(db, PERFORMANCE_COLLECTION, access.salesmanKey)
  );
  if (auth.currentUser?.uid !== access.uid) {
    throw new DashboardAccessError('The signed-in account changed. Please try again.');
  }

  if (!performanceSnapshot.exists()) {
    throw new DashboardAccessError('No performance record is linked to this salesman profile.');
  }

  return toPerformanceRecord(performanceSnapshot);
}
