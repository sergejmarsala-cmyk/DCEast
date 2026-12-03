/**
 * Модуль безопасности: защита от XSS (экранирование HTML),
 * валидация входных данных и ролевой контроль доступа (RBAC).
 */

const HTML_ESCAPE_MAP = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;'
};

export function escapeHTML(value) {
  if (value === null || value === undefined) return '';
  return String(value).replace(/[&<>"']/g, ch => HTML_ESCAPE_MAP[ch]);
}

export function sanitizeNumber(value, min = 0, max = 1_000_000, fallback = 0) {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, num));
}

export function normalizeUser(u) {
  return {
    email: String(u?.email || '').trim().toLowerCase(),
    role: ['admin', 'manager', 'shift_lead', 'user'].includes(u?.role) ? u.role : 'user',
    warehouseAccess: u?.warehouseAccess || 'all',
    departmentAccess: u?.departmentAccess || 'all',
    employeeId: u?.employeeId || ''
  };
}

export function isDepartmentMonthClosed(state, periodKey, warehouseId, department) {
  const closed = state.closedMonths || {};
  return Boolean(
    closed[`${periodKey}::${warehouseId}::${department}`] ||
    closed[`${periodKey}::${warehouseId}::all`] ||
    closed[`${periodKey}::all::all`]
  );
}

export function canUserEditScheduleForEmployee(state, currentUser, periodKey, emp) {
  if (!currentUser || !emp) return false;
  if (currentUser.role === 'user') return false;
  if (currentUser.role === 'admin') return true;

  if (currentUser.warehouseAccess !== 'all' && currentUser.warehouseAccess !== emp.warehouseId) {
    return false;
  }
  if (currentUser.departmentAccess && currentUser.departmentAccess !== 'all' && currentUser.departmentAccess !== emp.department) {
    return false;
  }
  if (isDepartmentMonthClosed(state, periodKey, emp.warehouseId, emp.department)) {
    return false;
  }
  return currentUser.role === 'manager' || currentUser.role === 'shift_lead';
}

export function canUserEditMoneyAdjustments(state, currentUser, periodKey, emp) {
  if (!currentUser || !emp) return false;
  if (currentUser.role === 'admin') return true;
  if (currentUser.role === 'manager') {
    if (currentUser.warehouseAccess !== 'all' && currentUser.warehouseAccess !== emp.warehouseId) return false;
    if (currentUser.departmentAccess && currentUser.departmentAccess !== 'all' && currentUser.departmentAccess !== emp.department) return false;
    return !isDepartmentMonthClosed(state, periodKey, emp.warehouseId, emp.department);
  }
  return false;
}

export function canUserSeePayroll(currentUser, emp) {
  if (!currentUser || !emp) return false;
  if (['admin', 'manager', 'shift_lead'].includes(currentUser.role)) return true;
  return Boolean(currentUser.employeeId && currentUser.employeeId === emp.id);
}

export function canUserCloseMonth(currentUser) {
  return currentUser?.role === 'admin' || currentUser?.role === 'manager';
}

export function canAccessSettings(currentUser) {
  return currentUser?.role === 'admin' || currentUser?.role === 'manager';
}

export function isEmployeeInManagerScope(currentUser, emp) {
  if (!currentUser || !emp) return false;
  if (currentUser.role === 'admin') return true;
  if (currentUser.role !== 'manager') return false;
  const whOk = currentUser.warehouseAccess === 'all' || emp.warehouseId === currentUser.warehouseAccess;
  const deptOk = !currentUser.departmentAccess || currentUser.departmentAccess === 'all' || emp.department === currentUser.departmentAccess;
  return whOk && deptOk;
}
