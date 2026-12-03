/**
 * Модуль импорта из Power BI (.xlsx, .xls, .csv, .json),
 * экспорта ведомости в CSV и синхронизации с Google Sheets Webhook.
 */
import { calculateEmployeePayroll, calculateNetHours } from './payroll.js';
import { escapeHTML } from './security.js';

export function buildExportDataset(state, employees, periodKey, year, month) {
  const whMap = Object.fromEntries(state.warehouses.map(w => [w.id, w.name]));

  return employees.map(emp => {
    const rec = state.records?.[periodKey]?.[emp.id] || { days: {} };
    const calc = calculateEmployeePayroll(emp, rec, state.settings, year, month);
    return {
      period: periodKey,
      warehouse: whMap[emp.warehouseId] || '',
      department: emp.department,
      name: emp.name,
      position: emp.position || '',
      phone: emp.phone || '',
      payType: emp.payType === 'salary' ? 'Ставка' : 'Почасовка',
      rate: emp.rate,
      tenure: emp.tenureYears,
      planHours: calc.planHours,
      factHours: calc.factHours,
      overtimeHours: calc.overtimeHours,
      basePay: calc.basePay,
      overtimePay: calc.overtimePay,
      sickDays: calc.sickDays,
      sickPercent: calc.sickPercent,
      sickMode: calc.sickIsManual ? 'Вручную' : 'Авто',
      sickPay: calc.sickPay,
      vacationDays: calc.vacationDays,
      vacationPay: calc.vacationPay,
      housing: calc.housing,
      bonus: calc.bonus,
      penalty: calc.penalty,
      totalPay: calc.totalPay
    };
  });
}

export function exportPayrollToCSV(rows, periodKey) {
  const headers = [
    'Период', 'Склад', 'Подразделение', 'ФИО', 'Должность', 'Телефон', 'Тип оплаты', 'Ставка/Тариф', 'Стаж (лет)',
    'План часов', 'Факт часов', 'Переработка (ч)', 'Оплата база (грн)', 'Переработка (грн)',
    'Больничные (дн)', '% Больничного', 'Режим % БЛ', 'Больничные (грн)', 'Отпуск (дн)', 'Отпускные (грн)',
    'Жильё (грн)', 'Премии/Доп (грн)', 'Штрафы (грн)', 'ИТОГО К ВЫПЛАТЕ (грн)'
  ];

  const sanitizeCsvCell = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;

  const csvLines = [
    headers.join(';'),
    ...rows.map(r => [
      r.period, sanitizeCsvCell(r.warehouse), sanitizeCsvCell(r.department),
      sanitizeCsvCell(r.name), sanitizeCsvCell(r.position), sanitizeCsvCell(r.phone),
      r.payType, r.rate, r.tenure, r.planHours, r.factHours, r.overtimeHours,
      r.basePay, r.overtimePay, r.sickDays, r.sickPercent + '%', r.sickMode, r.sickPay,
      r.vacationDays, r.vacationPay, r.housing, r.bonus, r.penalty, r.totalPay
    ].join(';'))
  ];

  const blob = new Blob(['\uFEFF' + csvLines.join('\n')], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `ZP_Tabel_${periodKey}.csv`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export function extractLastFirstKey(fullName) {
  const cleaned = String(fullName || '')
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/['’`]/g, '')
    .replace(/[^a-zа-яіїєґ\s-]/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return '';
  return cleaned.split(' ').filter(Boolean).slice(0, 2).sort().join(' ');
}

export function parsePowerBIDate(val) {
  if (val === null || val === undefined || val === '') return null;
  if (val instanceof Date && !isNaN(val)) {
    return { year: val.getFullYear(), month: val.getMonth(), day: val.getDate() };
  }
  if (typeof val === 'number' && val > 20000 && val < 80000) {
    const utcDays = Math.floor(val - 25569);
    const d = new Date(utcDays * 86400 * 1000);
    return { year: d.getUTCFullYear(), month: d.getUTCMonth(), day: d.getUTCDate() };
  }
  const s = String(val).trim();
  let m = s.match(/^(\d{1,2})[./-](\d{1,2})[./-](\d{4})/);
  if (m) return { year: Number(m[3]), month: Number(m[2]) - 1, day: Number(m[1]) };
  m = s.match(/^(\d{4})[./-](\d{1,2})[./-](\d{1,2})/);
  if (m) return { year: Number(m[1]), month: Number(m[2]) - 1, day: Number(m[3]) };
  return null;
}

export function parsePowerBIHours(val) {
  if (val === null || val === undefined || val === '') return 0;
  if (typeof val === 'number') {
    return val >= 0 && val < 1 ? Number((val * 24).toFixed(2)) : Number(val.toFixed(2));
  }
  const s = String(val).trim();
  if (s.includes(':')) {
    const parts = s.split(':').map(Number);
    if (parts.length >= 2 && !parts.some(isNaN)) {
      return Number((parts[0] + parts[1] / 60 + ((parts[2] || 0) / 3600)).toFixed(2));
    }
  }
  const num = Number(s.replace(',', '.'));
  return isNaN(num) ? 0 : Number(num.toFixed(2));
}

export function renderImportPreviewRows(pendingImportRows, state, periodKey, year, month) {
  return pendingImportRows.map(r => {
    const rec = state.records?.[periodKey]?.[r.emp.id] || { days: {} };
    const currentCalc = calculateEmployeePayroll(r.emp, rec, state.settings, year, month);
    const periodDays = r.daysMap[periodKey] || {};
    const dayNums = Object.keys(periodDays).map(Number).sort((a, b) => a - b);
    const datesLabel = dayNums.length > 0
      ? `${periodKey} (${dayNums.map(d => String(d).padStart(2, '0')).join(', ')})`
      : 'Сводно за месяц';

    const targetHours = r.isDaily
      ? Number(dayNums.reduce((acc, d) => acc + (periodDays[d]?.netHours || 0), 0).toFixed(2))
      : r.totalNetHours;

    const diff = (targetHours - currentCalc.factHours).toFixed(2);
    return `<tr>
      <td class="p-2 font-semibold">${escapeHTML(r.emp.name)}</td>
      <td class="p-2 text-[11px] text-slate-500">${escapeHTML(r.fileRawName)}</td>
      <td class="p-2 text-[11px]">${escapeHTML(datesLabel)}</td>
      <td class="p-2 text-center font-medium">${dayNums.length || r.totalDays}</td>
      <td class="p-2 font-semibold">${targetHours} ч <span class="text-[10px] font-normal text-slate-400">(было ${currentCalc.factHours} ч)</span></td>
      <td class="p-2 text-xs">${r.approvedDays} из ${r.totalDays}</td>
      <td class="p-2 text-xs">${Math.abs(Number(diff)) > 0.05
        ? `<span class="text-amber-600 font-semibold">Δ ${Number(diff) > 0 ? '+' : ''}${diff} ч</span>`
        : '<span class="text-emerald-600 font-semibold">Совпадает ✓</span>'}</td>
    </tr>`;
  }).join('');
}
