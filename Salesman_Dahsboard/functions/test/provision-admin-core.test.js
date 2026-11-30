'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { provisionVerifiedAdmin } = require('../provision-admin-core');

function makeFakeFirestore(initial = {}) {
  const records = new Map(Object.entries(initial));
  let creates = 0;
  const fake = {
    collection(name) {
      return {
        doc(id) {
          const path = `${name}/${id}`;
          return { path };
        }
      };
    },
    async runTransaction(callback) {
      return callback({
        async get(ref) {
          const value = records.get(ref.path);
          return {
            exists: value !== undefined,
            data: () => value
          };
        },
        create(ref, value) {
          if (records.has(ref.path)) throw new Error('already exists');
          records.set(ref.path, value);
          creates += 1;
        }
      });
    },
    records,
    get creates() { return creates; }
  };
  return fake;
}

function token(email = 'shivhari@gmail.com', extra = {}) {
  return {
    uid: 'test-uid',
    email,
    email_verified: true,
    firebase: { sign_in_provider: 'google.com' },
    ...extra
  };
}

test('creates only the allowlisted verified Google Admin document', async () => {
  const db = makeFakeFirestore();
  const result = await provisionVerifiedAdmin(token(), db);
  assert.deepEqual(result, { status: 'created' });
  assert.deepEqual(db.records.get('admins/test-uid'), {
    Role: 'Admin', Status: 'Active', Email_ID: 'shivhari@gmail.com'
  });
  assert.equal(db.creates, 1);
});

test('repeated provisioning is idempotent and does not overwrite an active record', async () => {
  const existing = { Role: 'Admin', Status: 'Active', Email_ID: 'shivhari@gmail.com', Extra: 'preserve' };
  const db = makeFakeFirestore({ 'admins/test-uid': existing });
  assert.deepEqual(await provisionVerifiedAdmin(token(), db), { status: 'already-active' });
  assert.deepEqual(db.records.get('admins/test-uid'), existing);
  assert.equal(db.creates, 0);
});

test('rejects emails outside the allowlist', async () => {
  const db = makeFakeFirestore();
  await assert.rejects(provisionVerifiedAdmin(token('outside@example.com'), db), { status: 403 });
  assert.equal(db.creates, 0);
});

test('rejects unverified or non-Google identities', async () => {
  const db = makeFakeFirestore();
  await assert.rejects(provisionVerifiedAdmin(token('shivhari@gmail.com', { email_verified: false }), db), { status: 403 });
  await assert.rejects(provisionVerifiedAdmin(token('shivhari@gmail.com', { firebase: { sign_in_provider: 'password' } }), db), { status: 403 });
  assert.equal(db.creates, 0);
});

test('rejects a Salesman conflict without changing either role record', async () => {
  const salesman = { Role: 'Salesman', Account_Status: 'Active', Salesman_Key: 's-key' };
  const db = makeFakeFirestore({ 'salesman_auth/test-uid': salesman });
  await assert.rejects(provisionVerifiedAdmin(token(), db), { status: 409 });
  assert.deepEqual(db.records.get('salesman_auth/test-uid'), salesman);
  assert.equal(db.records.has('admins/test-uid'), false);
  assert.equal(db.creates, 0);
});

test('does not repair or overwrite an existing invalid Admin record', async () => {
  const invalid = { Role: 'Admin', Status: 'Inactive', Email_ID: 'wrong@example.com' };
  const db = makeFakeFirestore({ 'admins/test-uid': invalid });
  await assert.rejects(provisionVerifiedAdmin(token(), db), { status: 409 });
  assert.deepEqual(db.records.get('admins/test-uid'), invalid);
  assert.equal(db.creates, 0);
});
