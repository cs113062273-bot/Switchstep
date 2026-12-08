// What a rider should expect if one elevator on a route fails, weighted by how
// often each elevator has actually been noticed as out of service (MBTA LAMP
// alerts, 2019–2026, public/data/notice-history.json).
//
// The route analysis gives, for every elevator it uses, the total journey time if
// that elevator fails on arrival (`attempts`, with `seconds` null when no backup
// exists). This averages those times, giving each failure point the weight of its
// elevator. An elevator with no notices still gets weight 1, so it is not ignored.
//
// Notice counts are not outage hours: they say how often an elevator has been
// reported, not how long it was out. The average is therefore a conditional on
// "a failure happens on this route", not a probability of failure.

const weightOf = (liftAlerts, lift) => (liftAlerts?.[lift] ?? 0) + 1;

export function failureExposure(route, liftAlerts = {}) {
  const attempts = route.attempts || [];
  if (!attempts.length) {
    return { expected: route.seconds, disconnectShare: 0, mostLikely: null, lifts: 0 };
  }
  const counts = new Map();
  for (const item of attempts) counts.set(item.facility, (counts.get(item.facility) || 0) + 1);
  let total = 0, disconnected = 0, connectedTotal = 0;
  let mostLikely = null;
  for (const item of attempts) {
    const weight = weightOf(liftAlerts, item.facility) / counts.get(item.facility);
    total += weight;
    if (item.seconds == null) disconnected += weight;
    else connectedTotal += weight * item.seconds;
    const alerts = liftAlerts?.[item.facility] ?? 0;
    if (!mostLikely || alerts > mostLikely.alerts) mostLikely = { lift: item.facility, alerts };
  }
  const connected = total - disconnected;
  return {
    expected: connected > 0 ? Math.round(connectedTotal / connected) : null,
    disconnectShare: disconnected / total,
    mostLikely,
    lifts: counts.size
  };
}
