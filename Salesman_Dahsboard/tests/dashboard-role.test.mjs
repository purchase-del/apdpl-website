import test from 'node:test';
import assert from 'node:assert/strict';
import { dashboardPathForRole, resolveDashboardRoleFromRecords } from '../js/dashboard-role.mjs';

test('Nandini active Salesman mapping resolves to Salesman dashboard', () => {
  const access = resolveDashboardRoleFromRecords({
    uid: 'Zhzzqm4MKqc8ZlxTyxZMqq096h12',
    email: 'salepromtion@gmail.com',
    adminRecord: null,
    salesmanMapping: {
      Role: 'Salesman',
      Account_Status: 'Active',
      Salesman_Key: '22609_2468'
    }
  });
  assert.deepEqual(access, {
    role: 'Salesman',
    uid: 'Zhzzqm4MKqc8ZlxTyxZMqq096h12',
    salesmanKey: '22609_2468'
  });
  assert.equal(dashboardPathForRole(access.role), './salesman-dashboard.html');
});

test('active Admin record resolves only to Admin dashboard', () => {
  const access = resolveDashboardRoleFromRecords({
    uid: 'admin-uid',
    email: 'aushad9@gmail.com',
    adminRecord: { Role: 'Admin', Status: 'Active', Email_ID: 'aushad9@gmail.com' },
    salesmanMapping: null
  });
  assert.equal(access.role, 'Admin');
  assert.equal(dashboardPathForRole(access.role), './admin-dashboard.html');
});

test('dual role records are rejected', () => {
  assert.throws(() => resolveDashboardRoleFromRecords({
    uid: 'dual-uid', email: 'user@example.com',
    adminRecord: { Role: 'Admin', Status: 'Active', Email_ID: 'user@example.com' },
    salesmanMapping: { Role: 'Salesman', Account_Status: 'Active', Salesman_Key: 'key' }
  }), /conflicting dashboard role records/);
});

test('missing, inactive, or malformed mappings are rejected', () => {
  assert.throws(() => resolveDashboardRoleFromRecords({ uid: 'x', email: 'x@example.com', adminRecord: null, salesmanMapping: null }), /No active dashboard role/);
  assert.throws(() => resolveDashboardRoleFromRecords({ uid: 'x', email: 'x@example.com', adminRecord: null, salesmanMapping: { Role: 'Salesman', Account_Status: 'Inactive', Salesman_Key: 'key' } }), /not authorized for the Salesman Dashboard/);
  assert.throws(() => dashboardPathForRole('Unknown'), /No active dashboard role/);
});
