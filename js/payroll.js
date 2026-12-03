/**
 * Движок расчёта табеля, переработок, больничных, отпускных и почасовых ставок на часть месяца.
 */

export function calculateNetHours(rawHours, lunchThreshold = 7) {
  const h = Number(rawHours) || 0;
  const threshold = Number(lunchThreshold) || 7;
  return h > threshold ? Math.max(0, h - 1) : h;
}

export function getTenureSickLeavePercent(tenureYears) {
  const t = Number(tenureYears) || 0;
  if (t < 1) return 50;
  if (t < 3) return 70;
  return 100;
}

export function getSickLeavePercent(emp) {
  if (
    emp.sickLeaveMode === 'manual' &&
    emp.sickLeavePercent !== null &&
    emp.sickLeavePercent !== undefined &&
    !Number.isNaN(Number(emp.sickLeavePercent))
  ) {
    return Math.max(0, Math.min(100, Number(emp.sickLeavePercent)));
  }
  return getTenureSickLeavePercent(emp.tenureYears);
}

export function getEffectiveHourlyRateForDay(rec, day, baseHourlyRate) {
  const cell = rec.days?.[day];
  if (cell && cell.overrideRate !== null && cell.overrideRate !== undefined && cell.overrideRate !== '' && Number(cell.overrideRate) > 0) {
    return { rate: Number(cell.overrideRate), isCustom: true };
  }
  const ranges = rec.periodRates || [];
  for (let i = ranges.length - 1; i >= 0; i--) {
    const r = ranges[i];
    if (day >= Number(r.startDay) && day <= Number(r.endDay) && Number(r.rate) > 0) {
      return { rate: Number(r.rate), isCustom: true };
    }
  }
  return { rate: baseHourlyRate, isCustom: false };
}

export function calculateEmployeePayroll(emp, rec, settings, year, month) {
  const planHours = Number(settings.normHours) || 210;
  const lunchThreshold = Number(settings.lunchThreshold) || 7;
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const mult = Number(emp.overtimeMultiplier) || 1.5;

  const defaultHourlyRate = emp.payType === 'hourly'
    ? Number(emp.rate)
    : (Number(emp.rate) / planHours);

  let cumulativeNetHours = 0;
  let basePay = 0;
  let overtimePay = 0;
  let sickDays = 0;
  let vacationDays = 0;
  let hasCustomPeriodRate = Array.isArray(rec.periodRates) && rec.periodRates.length > 0;

  for (let d = 1; d <= daysInMonth; d++) {
    const cell = rec.days?.[d];
    if (!cell) continue;

    if (cell.type === 'W' || cell.type === 'D') {
      const dayNet = calculateNetHours(cell.rawHours, lunchThreshold);
      if (dayNet > 0) {
        const { rate: dayRate, isCustom } = getEffectiveHourlyRateForDay(rec, d, defaultHourlyRate);
        if (isCustom) hasCustomPeriodRate = true;

        const prevCum = cumulativeNetHours;
        const nextCum = Number((prevCum + dayNet).toFixed(4));

        const basePart = Math.max(0, Math.min(nextCum, planHours) - Math.min(prevCum, planHours));
        const otPart = Math.max(0, nextCum - Math.max(prevCum, planHours));

        basePay += basePart * dayRate;
        overtimePay += otPart * dayRate * mult;
        cumulativeNetHours = nextCum;
      }
    } else if (cell.type === 'B') {
      sickDays++;
    } else if (cell.type === 'O') {
      vacationDays++;
    }
  }

  const factHours = Number(cumulativeNetHours.toFixed(2));
  const overtimeHours = Number(Math.max(0, factHours - planHours).toFixed(2));

  if (emp.payType === 'salary' && factHours >= planHours && !hasCustomPeriodRate) {
    basePay = Number(emp.rate);
  }

  const dailyRate = defaultHourlyRate * 9;
  const sickPercent = getSickLeavePercent(emp);
  const sickPay = sickDays * dailyRate * (sickPercent / 100);
  const vacationPay = vacationDays * dailyRate;

  const housing = Number(rec.housing) || 0;
  const bonus = Number(rec.bonus) || 0;
  const penalty = Number(rec.penalty) || 0;

  const totalPay = Math.max(0, Math.round(basePay + overtimePay + sickPay + vacationPay + housing + bonus - penalty));

  return {
    planHours,
    factHours,
    overtimeHours,
    hourlyRate: Math.round(defaultHourlyRate * 100) / 100,
    hasCustomPeriodRate,
    basePay: Math.round(basePay),
    overtimePay: Math.round(overtimePay),
    sickDays,
    sickPercent,
    sickIsManual: emp.sickLeaveMode === 'manual',
    sickPay: Math.round(sickPay),
    vacationDays,
    vacationPay: Math.round(vacationPay),
    housing,
    bonus,
    penalty,
    totalPay
  };
}
