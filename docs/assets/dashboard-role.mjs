export class DashboardAccessError extends Error {
  constructor(message, code = 'dashboard/access-denied') {
    super(message);
    this.name = 'DashboardAccessError';
    this.code = code;
  }
}

export function resolveDashboardRoleFromRecords({ uid, email, adminRecord, salesmanMapping }) {
  if (adminRecord && salesmanMapping) {
    throw new DashboardAccessError('This account has conflicting dashboard role records. Contact an administrator.');
  }

  if (adminRecord) {
    if (
      adminRecord.Role !== 'Admin' ||
      adminRecord.Status !== 'Active' ||
      typeof adminRecord.Email_ID !== 'string' ||
      adminRecord.Email_ID.trim().toLowerCase() !== email
    ) {
      throw new DashboardAccessError('This account is not authorized for the Admin Dashboard.');
    }
    return { role: 'Admin', uid, email };
  }

  if (salesmanMapping) {
    if (
      salesmanMapping.Role !== 'Salesman' ||
      salesmanMapping.Account_Status !== 'Active' ||
      typeof salesmanMapping.Salesman_Key !== 'string' ||
      !salesmanMapping.Salesman_Key.trim()
    ) {
      throw new DashboardAccessError('This account is not authorized for the Salesman Dashboard.');
    }
    return { role: 'Salesman', uid, salesmanKey: salesmanMapping.Salesman_Key };
  }

  throw new DashboardAccessError('No active dashboard role is assigned to this account.');
}

export function dashboardPathForRole(role) {
  if (role === 'Admin') return './admin-dashboard.html';
  if (role === 'Salesman') return './salesman-dashboard.html';
  throw new DashboardAccessError('No active dashboard role is assigned to this account.');
}
