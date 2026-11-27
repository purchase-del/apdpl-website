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
const SALESMAN_COLLECTION = 'salesmen';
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
  const adminSnapshot = await getDoc(
    doc(db, ADMIN_COLLECTION, user.uid)
  );

  if (!adminSnapshot.exists()) {
    throw new DashboardAccessError('This account is not authorized for the Admin Dashboard.');
  }

  const admin = adminSnapshot.data();

  if (
    admin.Role !== 'Admin' ||
    admin.Status !== 'Active' ||
    typeof admin.Email_ID !== 'string' ||
    admin.Email_ID.trim().toLowerCase() !== email
  ) {
    throw new DashboardAccessError('This account is not authorized for the Admin Dashboard.');
  }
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

  return snapshot.docs.map(toPerformanceRecord);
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

export async function loadSalesmanPerformance() {
  const { email } = requireCurrentIdentity();

  // Resolve only the authenticated email to an active profile. Ambiguous
  // mappings fail closed; no selector, URL, or caller-provided key is used.
  const profileQuery = query(
    collection(db, SALESMAN_COLLECTION),
    where('Normalized_Email', '==', email),
    where('Role', '==', 'Salesman'),
    where('Account_Status', '==', 'Active'),
    limit(2)
  );

  const profiles = await getDocs(profileQuery);
  if (auth.currentUser?.email?.trim().toLowerCase() !== email) {
    throw new DashboardAccessError('The signed-in account changed. Please try again.');
  }

  if (profiles.size > 1) {
    throw new DashboardAccessError(
      'This email is linked to multiple active salesman profiles. Contact an administrator.',
      'dashboard/ambiguous-profile'
    );
  }
  if (profiles.size === 0) {
    throw new DashboardAccessError('No active salesman profile is linked to this account.');
  }

  const profileSnapshot = profiles.docs[0];
  const profile = profileSnapshot.data();

  if (
    profile.Role !== 'Salesman' ||
    profile.Account_Status !== 'Active' ||
    typeof profile.Normalized_Email !== 'string' ||
    profile.Normalized_Email !== email
  ) {
    throw new DashboardAccessError('No active salesman profile is linked to this account.');
  }

  if (auth.currentUser?.email?.trim().toLowerCase() !== email) {
    throw new DashboardAccessError('The signed-in account changed. Please try again.');
  }

  // Salesman_Key is the existing salesmen document ID and performance ID.
  const performanceSnapshot = await getDoc(
    doc(db, PERFORMANCE_COLLECTION, profileSnapshot.id)
  );

  if (!performanceSnapshot.exists()) {
    throw new DashboardAccessError('No performance record is linked to this salesman profile.');
  }

  return toPerformanceRecord(performanceSnapshot);
}
