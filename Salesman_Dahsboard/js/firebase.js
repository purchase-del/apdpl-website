import {
  getApps,
  initializeApp
} from 'https://www.gstatic.com/firebasejs/12.19.0/firebase-app.js';

import {
  getAuth,
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithPopup,
  signOut
} from 'https://www.gstatic.com/firebasejs/12.19.0/firebase-auth.js';

import {
  getFirestore
} from 'https://www.gstatic.com/firebasejs/12.19.0/firebase-firestore.js';

const firebaseConfig = Object.freeze({
  apiKey: 'AIzaSyBfvw-kz2VRPsuvoOJ8Fz5M5b448uhRY_I',
  authDomain: 'apdpl-salesman-dashboard-2cad6.firebaseapp.com',
  projectId: 'apdpl-salesman-dashboard-2cad6',
  storageBucket: 'apdpl-salesman-dashboard-2cad6.firebasestorage.app',
  messagingSenderId: '515801530316',
  appId: '1:515801530316:web:5ab48e8cfe2f5f0493a769'
});

const existingDefaultApp = getApps().find(
  (app) => app.name === '[DEFAULT]'
);

if (
  existingDefaultApp &&
  existingDefaultApp.options.projectId !== firebaseConfig.projectId
) {
  throw new Error('The existing Firebase app uses a different project.');
}

const firebaseApp = existingDefaultApp || initializeApp(firebaseConfig);
const auth = getAuth(firebaseApp);
const db = getFirestore(firebaseApp);
const googleProvider = new GoogleAuthProvider();

export {
  firebaseApp,
  auth,
  db,
  googleProvider,
  onAuthStateChanged,
  signInWithPopup,
  signOut
};
