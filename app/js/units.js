/** Weights are stored in kg. Convert only at the display and input boundary. */

export const KG_PER_LB = 0.45359237;
const STEP = { kg: 0.25, lb: 0.5 };

/** @param {number} kg @param {'kg'|'lb'} unit */
export const toUnit = (kg, unit) => (unit === 'lb' ? kg / KG_PER_LB : kg);

/** @param {number} value @param {'kg'|'lb'} unit */
export const fromUnit = (value, unit) => (unit === 'lb' ? value * KG_PER_LB : value);

/** Display value, rounded to 0.25 kg or 0.5 lb. */
export const displayWeight = (kg, unit) => Math.round(toUnit(kg, unit) / STEP[unit]) * STEP[unit];

export const formatNumber = (n, digits = 2) => String(Number(n.toFixed(digits)) || 0);

export const formatWeight = (kg, unit) => `${formatNumber(displayWeight(kg, unit))} ${unit}`;

export const formatVolume = (kg, unit) => `${Math.round(toUnit(kg, unit)).toLocaleString('en-US')} ${unit}`;

export const formatRate = (kgPerWeek, unit) => {
  const v = toUnit(kgPerWeek, unit);
  return `${v > 0 ? '+' : ''}${formatNumber(v)} ${unit}/week`;
};

/** Parse a number typed by the user, accepting a decimal comma. Returns null when it is not a number. */
export function parseNumber(text) {
  const t = String(text).trim().replace(',', '.');
  if (t === '') return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}
