import {
  auth,
  googleProvider,
  onAuthStateChanged,
  signInWithPopup,
  signOut
} from './firebase.js';
import { resolveDashboardRole } from './performance-data.js';

const statusElement = document.getElementById('entryStatus');
const signInButton = document.getElementById('googleSignInButton');
const signOutButton = document.getElementById('signOutButton');
let authStateVersion = 0;

signInButton.addEventListener('click', async () => {
  signInButton.disabled = true;
  statusElement.textContent = 'Opening Google Sign-In…';
  try {
    await signInWithPopup(auth, googleProvider);
  } catch (error) {
    statusElement.textContent = error?.message || 'Google Sign-In could not be completed.';
  } finally {
    signInButton.disabled = false;
  }
});

signOutButton.addEventListener('click', async () => {
  statusElement.textContent = 'Signing out…';
  try {
    await signOut(auth);
  } catch (error) {
    statusElement.textContent = error?.message || 'Sign-out could not be completed.';
  }
});

onAuthStateChanged(auth, async (user) => {
  const version = ++authStateVersion;
  signOutButton.hidden = !user;

  if (!user) {
    signInButton.hidden = false;
    statusElement.textContent = 'Sign in with your authorized Google account to continue.';
    return;
  }

  signInButton.hidden = true;
  if (user.emailVerified !== true) {
    statusElement.textContent = 'Access denied. This Google account must have a verified email address.';
    return;
  }

  statusElement.textContent = 'Checking your authorized dashboard role…';
  try {
    const access = await resolveDashboardRole();
    if (version !== authStateVersion || auth.currentUser !== user) return;
    const target = access.role === 'Admin' ? './admin-dashboard.html' : './salesman-dashboard.html';
    window.location.replace(target);
  } catch (error) {
    if (version !== authStateVersion || auth.currentUser !== user) return;
    statusElement.textContent = error?.message || 'Access denied. No unique active dashboard role is assigned.';
  }
});
