export const MBTA_ALERTS = 'https://cdn.mbta.com/realtime/Alerts_enhanced.json';

function translation(value) {
  const entries = value?.translation || [];
  return (entries.find(item => item.language?.startsWith('en')) || entries[0])?.text || '';
}

export function parseMbtaAlertSnapshot(input) {
  const at = Number(input?.header?.timestamp);
  if (!Number.isSafeInteger(at) || at <= 0 || !Array.isArray(input.entity) || input.header.incrementality === 'DIFFERENTIAL') {
    throw new Error('Choose a complete MBTA Enhanced GTFS Realtime alert JSON file.');
  }
  const notices = [];
  for (const entity of input.entity) {
    const alert = entity.alert;
    if (entity.is_deleted || alert?.effect_detail !== 'ELEVATOR_CLOSURE') continue;
    const periods = alert.active_period || [];
    const active = periods.length ? periods.some(period => (period.start ?? 0) <= at && (period.end ?? Infinity) > at)
      : ['NEW', 'ONGOING'].includes(alert.alert_lifecycle);
    if (!active) continue;
    const liftIds = new Set((alert.informed_entity || []).flatMap(item => Array.isArray(item.facility)
      ? item.facility : [item.facility_id || item.facility]).filter(Boolean).map(String));
    for (const lift of liftIds) notices.push({
      id: String(entity.id), lift, title: translation(alert.header_text), guidance: translation(alert.description_text)
    });
  }
  return { at, version: input.header.feed_version || '', notices };
}
