// The game calendar (SPEC §5.5): a Sunday-to-Saturday week, one week per season, 28 days a year.
// Time is counted in game minutes since the start: day 0 is a spring Sunday in year 1.

export const DAY_MIN = 1440;
export const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
export const SEASONS = ['Spring', 'Summer', 'Fall', 'Winter'];
export const GAME_SECONDS_PER_SECOND = 6; // at 1×: one game day takes 4 real hours
export const MAX_SPEED = 500; // the slider's top speed (a weekday in about 30 seconds)
export const START_MINUTE = 5 * 60; // the game opens at 05:00 on day one

export function dateOf(minute) {
  const day = Math.floor(minute / DAY_MIN);
  return {
    day,
    dow: day % 7,
    season: Math.floor(day / 7) % 4,
    year: Math.floor(day / 28) + 1,
    minuteOfDay: minute - day * DAY_MIN,
  };
}

export function formatClock(minute) {
  const d = dateOf(minute);
  const m = Math.floor(d.minuteOfDay);
  const hh = String(Math.floor(m / 60)).padStart(2, '0');
  const mm = String(m % 60).padStart(2, '0');
  return `Y${d.year} ${SEASONS[d.season]} · ${DAYS[d.dow]} ${hh}:${mm}`;
}
