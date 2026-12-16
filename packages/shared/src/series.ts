export type DailyCount = {
  date: string;
  count: number;
};

const DAY_MS = 86_400_000;

function utcMidnight(date: Date): number {
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
}

/**
 * Build a UTC daily count series from real timestamps.
 * Days with no events stay at zero. Nothing is interpolated.
 */
export function buildDailyCounts(now: Date, days: number, timestamps: readonly Date[]): DailyCount[] {
  if (!Number.isInteger(days) || days < 1 || days > 366) {
    throw new Error("days must be an integer from 1 to 366");
  }
  const end = utcMidnight(now);
  const start = end - (days - 1) * DAY_MS;
  const series: DailyCount[] = [];
  for (let index = 0; index < days; index += 1) {
    const time = start + index * DAY_MS;
    series.push({ date: new Date(time).toISOString().slice(0, 10), count: 0 });
  }
  for (const timestamp of timestamps) {
    const index = Math.floor((utcMidnight(timestamp) - start) / DAY_MS);
    const bucket = series[index];
    if (bucket) {
      bucket.count += 1;
    }
  }
  return series;
}
