import test from 'node:test';
import assert from 'node:assert/strict';
import { dashboardPathForRole, resolveDashboardRoleFromRecords } from '../js/dashboard-role.mjs';

test('an active Salesman mapping resolves to Salesman dashboard', () => {
  const access = resolveDashboardRoleFromRecords({
    uid: 'sample-salesman-uid',
    email: 'sample@example.invalid',
    adminRecord: null,
    salesmanMapping: {
      Role: 'Salesman',
      Account_Status: 'Active',
      Salesman_Key: 'SAMPLE-0001'
    }
  });
  assert.deepEqual(access, {
    role: 'Salesman',
    uid: 'sample-salesman-uid',
    salesmanKey: 'SAMPLE-0001'
  });
  assert.equal(dashboardPathForRole(access.role), './salesman-dashboard.html');
});

test('active Admin record resolves only to Admin dashboard', () => {
  const access = resolveDashboardRoleFromRecords({
    uid: 'admin-uid',
    email: 'admin@example.invalid',
    adminRecord: { Role: 'Admin', Status: 'Active', Email_ID: 'admin@example.invalid' },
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
