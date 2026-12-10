/* Tiny hook registry so modules can react to each other without circular
 * imports: e.g. automatic reorder rules run after any command that changes
 * a product's forecast. */
const forecastFns = [];
const deliveredFns = [];

export function onForecastChange(fn) { forecastFns.push(fn); }
export function forecastChanged(S, productIds) { for (const fn of forecastFns) fn(S, productIds); }

export function onOrderDelivered(fn) { deliveredFns.push(fn); }
export function orderDelivered(S, orderId) { for (const fn of deliveredFns) fn(S, orderId); }
