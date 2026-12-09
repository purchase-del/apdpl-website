import {
  auth,
  googleProvider,
  onAuthStateChanged,
  signInWithPopup,
  signOut
} from './firebase.js';
import { dashboardPathForRole, resolveDashboardRole } from './performance-data.js';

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
    console.error('Google sign-in failed:', error?.code || 'unknown');
    statusElement.textContent = 'Google Sign-In could not be completed. Check your connection and try again.';
  } finally {
    signInButton.disabled = false;
  }
});

signOutButton.addEventListener('click', async () => {
  statusElement.textContent = 'Signing out…';
  try {
    await signOut(auth);
  } catch (error) {
    console.error('Sign-out failed:', error?.code || 'unknown');
    statusElement.textContent = 'Sign-out could not be completed. Try again.';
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
    window.location.replace(dashboardPathForRole(access.role));
  } catch (error) {
    if (version !== authStateVersion || auth.currentUser !== user) return;
    console.error('Dashboard role lookup failed:', error?.code || 'unknown');
    statusElement.textContent = 'Access could not be verified. Contact an administrator if you believe this is an error.';
  }
});
