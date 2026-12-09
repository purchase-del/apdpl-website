import { auth, onAuthStateChanged, signInWithPopup, signOut, googleProvider } from './firebase.js';
import { loadSalesmanPerformance, resolveActiveSalesmanMapping, DashboardAccessError } from './performance-data.js';
import { startSyncStatus } from './sync-status.mjs';

'use strict';

startSyncStatus(document.getElementById('syncStatus'));

  var sampleData = null;
  var statusLabel = 'Loaded';
  var dataMode = 'firestore';
  var activeUser = null;
  var localPreviewEligible = false;
  var localProfile = null;
  var products = [
    { name: 'Pharma', key: 'Pharma' },
    { name: 'PL', key: 'Pl' },
    { name: 'Zenvito', key: 'Zenvito' }
  ];

  var ranks = [
    { letter: 'A', name: 'Achiever', min: 80, threshold: '80% and above', message: 'Excellent work! You are meeting the Achiever benchmark. Keep up your strong performance.' },
    { letter: 'B', name: 'Progressive', min: 70, threshold: '70%–79.99%', message: 'You are making good progress. A little more focus can take you to the Achiever benchmark.' },
    { letter: 'C', name: 'Developing', min: 50, threshold: '50%–69.99%', message: 'You are building momentum. Focused follow-through can help move your performance to the next level.' },
      { letter: 'D', name: 'Needs Focus', min: -Infinity, threshold: 'Below 50%', message: 'There is an opportunity to improve. Review your product targets and plan your next customer visits.' }
  ];

  var currency = new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    maximumFractionDigits: 0
  });
  var integer = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 0 });
  var percent = new Intl.NumberFormat('en-IN', { minimumFractionDigits: 1, maximumFractionDigits: 2 });

  function numeric(value) { return typeof value === 'number' && Number.isFinite(value) ? value : null; }
  function displayNumber(value, formatter, prefix) {
    return value === null || value === undefined ? '—' : (prefix || '') + formatter.format(value);
  }
  function mapRecord(record) {
    return {
      source: record,
      profile: { name: record.Salesman_Name || 'Unnamed salesman', code: record.Salesman_Code == null ? '—' : String(record.Salesman_Code), key: record.Salesman_Key, email: record.Email_ID, distributor: record.Distributor_Name || '—' },
      products: products.map(function (product) {
        var suffix = product.key;
        return {
          name: product.name,
          target: numeric(record['Target_' + suffix]),
          achievement: numeric(record['Achievement_' + suffix]),
          achievementPercent: numeric(record['Achievement_' + suffix + '_%']),
          uob: numeric(record['UOB_' + suffix]),
          newUob: numeric(record['New_UOB_' + suffix])
        };
      })
    };
  }

  function get(id) {
    return document.getElementById(id);
  }

  function setText(id, value) {
    get(id).textContent = value;
  }

  function setAuthenticatedEmail(email) {
    var emailElement = get('headingName');
    var verifiedEmail = typeof email === 'string' ? email.trim() : '';
    emailElement.textContent = verifiedEmail;
    emailElement.hidden = !verifiedEmail;
  }

  function createCell(row, value, className) {
    var cell = document.createElement('td');
    cell.textContent = value;
    if (className) cell.className = className;
    row.appendChild(cell);
    return cell;
  }

  function renderPerformance(totalTarget, totalAchievement) {
    var rows = get('performanceRows');
    var totals = get('performanceTotal');
    rows.textContent = '';
    totals.textContent = '';

    sampleData.products.forEach(function (product) {
      var row = document.createElement('tr');
      var achievementPercent = product.achievementPercent === null ? null : product.achievementPercent * 100;
      createCell(row, product.name);
      createCell(row, displayNumber(product.target, currency), 'numeric');
      createCell(row, displayNumber(product.achievement, currency), 'numeric');
      var pctCell = createCell(row, achievementPercent === null ? '—' : percent.format(achievementPercent) + '%', 'numeric percentage');
      pctCell.dataset.band = achievementPercent === null ? 'none' : achievementPercent >= 80 ? 'a' : achievementPercent >= 70 ? 'b' : achievementPercent >= 50 ? 'c' : 'd';
      rows.appendChild(row);
    });

    var overallPercent = totalTarget > 0 ? (totalAchievement / totalTarget) * 100 : 0;
    var totalRow = document.createElement('tr');
    createCell(totalRow, 'Total');
    createCell(totalRow, currency.format(totalTarget), 'numeric');
    createCell(totalRow, currency.format(totalAchievement), 'numeric');
    createCell(totalRow, percent.format(overallPercent) + '%', 'numeric percentage');
    totals.appendChild(totalRow);
  }

  function renderCustomers(totalUob, totalNewUob) {
    var rows = get('customerRows');
    var totals = get('customerTotal');
    rows.textContent = '';
    totals.textContent = '';

    sampleData.products.forEach(function (product) {
      var row = document.createElement('tr');
      createCell(row, product.name);
      createCell(row, displayNumber(product.uob, integer), 'numeric');
      createCell(row, displayNumber(product.newUob, integer), 'numeric');
      rows.appendChild(row);
    });

    var totalRow = document.createElement('tr');
    createCell(totalRow, 'Total');
    createCell(totalRow, integer.format(totalUob), 'numeric');
    createCell(totalRow, integer.format(totalNewUob), 'numeric');
    totals.appendChild(totalRow);
  }

  function getRank(achievementPercent) {
    return ranks.find(function (rank) {
      return achievementPercent >= rank.min;
    });
  }

  function renderRank(achievementPercent) {
    var rank = getRank(achievementPercent);
    setText('rankMedal', rank.letter);
    get('rankMedal').setAttribute('aria-label', 'Current sales rank: ' + rank.letter + ', ' + rank.name);
    setText('rankLetter', rank.letter);
    setText('rankName', rank.name);
    setText('rankThreshold', rank.threshold);
    setText('insightRank', rank.letter + ' · ' + rank.name);
    setText('insightText', 'Your overall achievement is ' + percent.format(achievementPercent) + '%, placing you in the ' + rank.name + ' category. ' + rank.message);
    setText('insightTitle', rank.letter === 'A' ? 'You’re progressing well' : 'Your next milestone is within reach');

    document.querySelectorAll('.rank-scale-item').forEach(function (item) {
      var matches = item.classList.contains('rank-' + rank.letter.toLowerCase());
      item.classList.toggle('is-current', matches);
      if (matches) item.setAttribute('aria-current', 'true');
      else item.removeAttribute('aria-current');
    });
  }

  function render() {
    setText('salesmanName', sampleData.profile.name);
    setText('avatarInitials', sampleData.profile.name.split(/\s+/).map(function (part) {
      return part.charAt(0);
    }).slice(0, 2).join('').toUpperCase());

    var totals = sampleData.products.reduce(function (result, product) {
      result.target += product.target || 0;
      result.achievement += product.achievement || 0;
      result.uob += product.uob || 0;
      result.newUob += product.newUob || 0;
      return result;
    }, { target: 0, achievement: 0, uob: 0, newUob: 0 });
    var overallPercent = totals.target > 0 ? (totals.achievement / totals.target) * 100 : 0;

    setText('totalTarget', currency.format(totals.target));
    setText('totalAchievement', currency.format(totals.achievement));
    setText('overallAchievement', percent.format(overallPercent) + '%');
    setText('totalUob', integer.format(totals.uob + totals.newUob));
    renderPerformance(totals.target, totals.achievement);
    renderCustomers(totals.uob, totals.newUob);
    renderRank(overallPercent);

    setText('lastSynced', dataMode === 'local' ? 'Local JSON preview · not Firestore' : 'Live Firestore');
    setText('dataModeNote', dataMode === 'local' ? 'LOCAL JSON PREVIEW · NOT FIRESTORE' : 'Authenticated dashboard');
    setText('dataStatus', statusLabel + ' record for ' + sampleData.profile.name + '.');
  }

  function initInteractions() {
    var links = document.querySelectorAll('.side-nav .nav-link');
    links.forEach(function (link) {
      link.addEventListener('click', function () {
        links.forEach(function (item) {
          item.classList.remove('is-active');
          item.removeAttribute('aria-current');
        });
        link.classList.add('is-active');
        link.setAttribute('aria-current', 'page');
      });
    });

    var notificationButton = get('notificationButton');
    var notificationPanel = get('notificationPanel');
    notificationButton.addEventListener('click', function () {
      var isOpen = notificationButton.getAttribute('aria-expanded') === 'true';
      notificationButton.setAttribute('aria-expanded', String(!isOpen));
      notificationPanel.hidden = isOpen;
    });
    document.addEventListener('click', function (event) {
      if (!event.target.closest('.notification-wrap')) {
        notificationButton.setAttribute('aria-expanded', 'false');
        notificationPanel.hidden = true;
      }
    });
    document.addEventListener('keydown', function (event) {
      if (event.key === 'Escape') {
        notificationButton.setAttribute('aria-expanded', 'false');
        notificationPanel.hidden = true;
      }
    });

    get('logoutButton').addEventListener('click', logout);
  }

  function logout() {
    setAuthenticatedEmail('');
    signOut(auth).catch(showGateError);
  }

  initInteractions();
  function isLocalHost() { return ['localhost', '127.0.0.1', '::1'].indexOf(window.location.hostname) !== -1; }

  function showGate(message, state) {
    get('dashboardApp').hidden = true;
    get('authGate').hidden = false;
    get('authGateMessage').textContent = message;
    get('googleSignInButton').hidden = state === 'denied';
    get('authSignOutButton').hidden = !activeUser;
    get('localJsonPreviewButton').hidden = !(isLocalHost() && state === 'network-error' && localPreviewEligible && activeUser && activeUser.emailVerified === true);
  }

  function showGateError(error) {
    showGate(error && error.message ? error.message : 'Could not complete the requested action.', 'network-error');
  }

  async function loadData(mode, expectedUser) {
    try {
      var record;
      if (mode === 'local') {
        if (!isLocalHost() || !activeUser || activeUser.emailVerified !== true || !activeUser.email) {
          throw new DashboardAccessError('Local JSON preview requires a signed-in, verified account and localhost.');
        }
        var response = await fetch('./data/sample-performance.json', { cache: 'no-store' });
        if (!response.ok) throw new Error('HTTP ' + response.status + ' while loading local JSON.');
        var payload = await response.json();
        if (!Array.isArray(payload.records)) throw new Error('Local JSON has no records array.');
        if (!localPreviewEligible || !localProfile || localProfile.uid !== activeUser.uid || localProfile.role !== 'Salesman') {
          throw new DashboardAccessError('An active salesman profile must be confirmed before local preview.');
        }
        var matches = payload.records.filter(function (item) {
          return item.Salesman_Key === localProfile.salesmanKey;
        });
        if (matches.length !== 1) throw new DashboardAccessError(matches.length ? 'This email matches multiple local records; preview is unavailable.' : 'No local record matches the signed-in email.');
        record = matches[0];
      } else {
        record = await loadSalesmanPerformance();
      }
      if (mode === 'firestore' && auth.currentUser !== expectedUser) return;
      if (mode === 'local' && (!localPreviewEligible || !activeUser || activeUser !== auth.currentUser || activeUser !== expectedUser)) return;
      dataMode = mode;
      localPreviewEligible = mode === 'local' && localPreviewEligible;
      sampleData = mapRecord(record);
      statusLabel = mode === 'local' ? 'LOCAL JSON PREVIEW · NOT FIRESTORE' : 'Live Firestore';
      setAuthenticatedEmail(activeUser && activeUser.emailVerified === true ? activeUser.email : '');
      get('dashboardApp').hidden = false;
      get('authGate').hidden = true;
      render();
    } catch (error) {
      if (mode === 'firestore' && auth.currentUser !== expectedUser) return;
      console.error('Salesman dashboard data load failed:', error && error.code || 'unknown');
      if (error instanceof DashboardAccessError || String(error && error.code || '').includes('permission-denied')) {
        localPreviewEligible = false;
        localProfile = null;
        showGate('This account is not authorized for the Salesman Dashboard.', 'denied');
      } else {
        localPreviewEligible = false;
        localProfile = null;
        if (mode === 'firestore' && isLocalHost() && activeUser) {
          try {
            localProfile = await resolveActiveSalesmanMapping();
            localPreviewEligible = true;
          } catch (profileError) {
            if (profileError instanceof DashboardAccessError || String(profileError && profileError.code || '').includes('permission-denied')) {
              showGate(profileError.message || 'No active salesman profile is linked to this account.', 'denied');
              return;
            }
          }
        }
        showGate('Could not load your authorized Firestore record. Check your connection and try again.' + (localPreviewEligible ? ' An active profile was confirmed; a clearly labeled localhost JSON preview is available.' : ''));
      }
    }
  }

  get('googleSignInButton').addEventListener('click', async function () {
    try { await signInWithPopup(auth, googleProvider); }
    catch (error) { showGateError(error); }
  });
  get('authSignOutButton').addEventListener('click', logout);
  get('localJsonPreviewButton').addEventListener('click', function () {
    if (localPreviewEligible && localProfile && activeUser && activeUser.emailVerified === true) loadData('local', activeUser);
  });
  onAuthStateChanged(auth, async function (user) {
    activeUser = user || null;
    localPreviewEligible = false;
    localProfile = null;
    if (!user) {
      setAuthenticatedEmail('');
      showGate('Sign in with your authorized Google account to continue.', 'signed-out');
      return;
    }
    if (user.emailVerified !== true) {
      setAuthenticatedEmail('');
      showGate('This Google account must have a verified email address.', 'denied');
      return;
    }
    showGate('Checking your salesman profile…', 'checking');
    await loadData('firestore', user);
  });
  if ('BroadcastChannel' in window) {
    var snapshotChannel = new BroadcastChannel('apdpl-salesman-snapshot-updated');
    snapshotChannel.onmessage = function (event) {
      if (event.data && event.data.type === 'local-json-updated' && dataMode === 'local' && localPreviewEligible && localProfile && activeUser) loadData('local', activeUser);
    };
  } else {
    window.addEventListener('storage', function (event) {
      if (event.key !== 'apdpl-salesman-snapshot-updated' || dataMode !== 'local' || !localPreviewEligible || !localProfile || !activeUser) return;
      var message;
      try { message = JSON.parse(event.newValue || 'null'); } catch (_error) { return; }
      if (message && message.type === 'local-json-updated') loadData('local', activeUser);
    });
  }
