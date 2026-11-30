'use strict';

const { initializeApp } = require('firebase-admin/app');
const { getAuth } = require('firebase-admin/auth');
const { getFirestore } = require('firebase-admin/firestore');
const { onRequest } = require('firebase-functions/v2/https');
const logger = require('firebase-functions/logger');
const { provisionVerifiedAdmin } = require('./provision-admin-core');

const PROJECT_ID = 'apdpl-salesman-dashboard-2cad6';
const ALLOWED_ORIGINS = [
  'https://www.apdpl.in',
  'https://apdpl.in',
  'http://localhost:8000',
  'http://127.0.0.1:8000'
];

const app = initializeApp({ projectId: PROJECT_ID });
const adminAuth = getAuth(app);
const db = getFirestore(app);

function responseError(res, status, message) {
  res.status(status).json({ message });
}

const provisionAdmin = onRequest({
  region: 'asia-south1',
  cors: ALLOWED_ORIGINS,
  maxInstances: 2,
  timeoutSeconds: 30
}, async (req, res) => {
  if (req.method !== 'POST') {
    res.set('Allow', 'POST');
    return responseError(res, 405, 'Method not allowed.');
  }

  const authorization = req.get('Authorization') || '';
  const match = authorization.match(/^Bearer\s+(.+)$/i);
  if (!match) {
    return responseError(res, 401, 'A Firebase sign-in token is required.');
  }

  try {
    // Verify signature, issuer, audience and revocation using the Admin SDK.
    // UID and email values in the request body are never trusted.
    const decodedToken = await adminAuth.verifyIdToken(match[1], true);
    const result = await provisionVerifiedAdmin(decodedToken);
    return res.status(200).json(result);
  } catch (error) {
    const status = Number.isInteger(error.status) ? error.status : 500;
    if (status >= 500) {
      logger.error('Admin provisioning failed.', { code: error.code || 'unknown' });
      return responseError(res, 500, 'Admin provisioning is temporarily unavailable.');
    }
    return responseError(res, status, error.message);
  }
});

module.exports = { provisionAdmin };
