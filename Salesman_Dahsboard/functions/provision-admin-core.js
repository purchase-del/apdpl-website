'use strict';

const ADMIN_EMAILS = new Set([
  'aruaravindan.aa@gmail.com',
  'aushad9@gmail.com',
  'purchase@apdpl.in',
  'shivhari@gmail.com',
  'cvjain1@gmail.com'
]);

async function provisionVerifiedAdmin(decodedToken, firestore) {
  const uid = decodedToken && decodedToken.uid;
  const email = decodedToken && decodedToken.email;

  if (
    typeof uid !== 'string' || !uid ||
    typeof email !== 'string' ||
    decodedToken.email_verified !== true ||
    !decodedToken.firebase ||
    decodedToken.firebase.sign_in_provider !== 'google.com'
  ) {
    const error = new Error('A verified Google account is required.');
    error.status = 403;
    throw error;
  }

  if (!ADMIN_EMAILS.has(email)) {
    const error = new Error('This account is not eligible for Admin provisioning.');
    error.status = 403;
    throw error;
  }

  const adminRef = firestore.collection('admins').doc(uid);
  const salesmanRef = firestore.collection('salesman_auth').doc(uid);

  return firestore.runTransaction(async (transaction) => {
    const [adminSnapshot, salesmanSnapshot] = await Promise.all([
      transaction.get(adminRef),
      transaction.get(salesmanRef)
    ]);

    if (salesmanSnapshot.exists) {
      const error = new Error('A conflicting Salesman role exists for this account.');
      error.status = 409;
      throw error;
    }

    if (adminSnapshot.exists) {
      const admin = adminSnapshot.data();
      if (
        admin.Role !== 'Admin' ||
        admin.Status !== 'Active' ||
        admin.Email_ID !== email
      ) {
        const error = new Error('An existing Admin record needs administrator review.');
        error.status = 409;
        throw error;
      }
      return { status: 'already-active' };
    }

    transaction.create(adminRef, {
      Role: 'Admin',
      Status: 'Active',
      Email_ID: email
    });
    return { status: 'created' };
  });
}

module.exports = { ADMIN_EMAILS, provisionVerifiedAdmin };
