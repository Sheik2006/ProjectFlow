export function progressPercent(completed: number, total: number): number {
  if (total <= 0) return 0;
  return Math.round((completed / total) * 100);
}

export function utilizationPercent(assignedHours: number, availableHours: number): number {
  if (availableHours <= 0) return assignedHours > 0 ? 100 : 0;
  return Math.round((assignedHours / availableHours) * 100);
}

export function countWorkingDays(from: Date, to: Date): number {
  let count = 0;
  const day = new Date(from);
  day.setUTCHours(0, 0, 0, 0);
  const end = new Date(to);
  end.setUTCHours(0, 0, 0, 0);
  while (day <= end) {
    if (day.getUTCDay() !== 0 && day.getUTCDay() !== 6) count += 1;
    day.setUTCDate(day.getUTCDate() + 1);
  }
  return count;
}
