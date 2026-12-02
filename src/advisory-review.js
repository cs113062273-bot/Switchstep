// Human transcriptions of the exit directions in seven archived MBTA notices.
// A station/elevator annotation constrains the route check. GTFS still supplies every leg.
export const reviewedExitDirections = new Map([
  ['1047077', { platform: '70058', turnAt: ['Wonderland'], elevator: '884' }],
  ['1048055', { platform: '70055', turnAt: ['Suffolk Downs'], elevator: '887' }],
  ['1047385', { platform: '70208', turnAt: ['North Station'] }],
  ['1047601', { platform: '70155', turnAt: ['Kenmore', 'Prudential'], elevator: '976' }],
  ['1047677', { platform: '74613', turnAt: ['Silver Line Way'], elevator: '935' }],
  ['1047212', { platform: '70069', turnAt: ['Kendall/MIT'], elevator: '860' }],
  ['1047428', { platform: '70240', turnAt: ['Copley'], elevator: '920' }]
]);

export function followsAdvisory(plan, review) {
  const rides = plan?.edges.filter(edge => edge.type === 'ride') || [];
  return rides.length === 2 && review.turnAt.includes(rides[0].toPoint.stationName) &&
    (!review.elevator || plan.edges.some(edge => edge.type === 'walk' && edge.facility === review.elevator &&
      edge.fromPoint.station === rides[1].toPoint.station && edge.start >= rides[1].end));
}
