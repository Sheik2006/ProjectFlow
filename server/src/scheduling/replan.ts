export interface ScheduleTask {
  id: string;
  startAt: Date | null;
  dueAt: Date | null;
  remainingHours: number;
  status: "backlog" | "ready" | "in_progress" | "in_review" | "blocked" | "done";
  manuallyConstrained: boolean;
  dependencyIds: string[];
  assigneeIds: string[];
  teamId: string | null;
}

export interface ReplanResult {
  impactedTaskIds: string[];
  revisedDates: Record<string, { startAt: string | null; dueAt: string | null }>;
  oldDates: Record<string, { startAt: string | null; dueAt: string | null }>;
  projectCompletionAt: string | null;
  assumptions: string[];
}

export class ScheduleCycleError extends Error {
  constructor() {
    super("Task dependency graph contains a cycle");
    this.name = "ScheduleCycleError";
  }
}

export class InvalidScheduleError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvalidScheduleError";
  }
}

const WORK_START_HOUR_UTC = 9;
const WORK_END_HOUR_UTC = 17;
const HOUR_MS = 60 * 60 * 1000;

// Durations and delayHours are productive hours; the calendar is UTC weekdays, 09:00-17:00.
function nextWorkdayStart(date: Date): Date {
  const next = new Date(date);
  next.setUTCDate(next.getUTCDate() + 1);
  next.setUTCHours(WORK_START_HOUR_UTC, 0, 0, 0);
  while (next.getUTCDay() === 0 || next.getUTCDay() === 6) {
    next.setUTCDate(next.getUTCDate() + 1);
  }
  return next;
}

function normalizeWorkStart(date: Date): Date {
  const result = new Date(date);
  const weekday = result.getUTCDay();
  if (weekday === 0 || weekday === 6) {
    result.setUTCHours(WORK_START_HOUR_UTC, 0, 0, 0);
    while (result.getUTCDay() === 0 || result.getUTCDay() === 6) {
      result.setUTCDate(result.getUTCDate() + 1);
    }
    return result;
  }

  const startOfWorkday = new Date(result);
  startOfWorkday.setUTCHours(WORK_START_HOUR_UTC, 0, 0, 0);
  const endOfWorkday = new Date(result);
  endOfWorkday.setUTCHours(WORK_END_HOUR_UTC, 0, 0, 0);
  if (result < startOfWorkday) return startOfWorkday;
  if (result >= endOfWorkday) return nextWorkdayStart(result);
  return result;
}

export function addWorkingHours(start: Date, hours: number): Date {
  if (!Number.isFinite(hours) || hours < 0) {
    throw new InvalidScheduleError("Working-hour duration must be a finite non-negative number");
  }
  if (!Number.isFinite(start.getTime())) {
    throw new InvalidScheduleError("Schedule date must be valid");
  }

  let cursor = normalizeWorkStart(start);
  let remainingMs = hours * HOUR_MS;
  while (remainingMs > 0) {
    const endOfWorkday = new Date(cursor);
    endOfWorkday.setUTCHours(WORK_END_HOUR_UTC, 0, 0, 0);
    const availableMs = endOfWorkday.getTime() - cursor.getTime();
    const consumedMs = Math.min(availableMs, remainingMs);
    cursor = new Date(cursor.getTime() + consumedMs);
    remainingMs -= consumedMs;
    if (remainingMs > 0) cursor = nextWorkdayStart(cursor);
  }
  return cursor;
}

function startAfterDelay(start: Date, delayHours: number): Date {
  return normalizeWorkStart(addWorkingHours(start, delayHours));
}

function serializeDates(startAt: Date | null, dueAt: Date | null) {
  return {
    startAt: startAt?.toISOString() ?? null,
    dueAt: dueAt?.toISOString() ?? null,
  };
}

export function replanFromDelay(
  tasks: ScheduleTask[],
  triggerTaskId: string,
  delayHours: number,
): ReplanResult {
  if (!Number.isFinite(delayHours) || delayHours < 0) {
    throw new InvalidScheduleError("Delay must be a finite non-negative number of working hours");
  }

  const taskById = new Map<string, ScheduleTask>();
  for (const task of tasks) {
    if (taskById.has(task.id)) throw new InvalidScheduleError(`Duplicate task ID: ${task.id}`);
    if (!Number.isFinite(task.remainingHours) || task.remainingHours < 0) {
      throw new InvalidScheduleError(`Task ${task.id} has invalid remaining effort`);
    }
    if (task.startAt && !Number.isFinite(task.startAt.getTime())) {
      throw new InvalidScheduleError(`Task ${task.id} has an invalid start date`);
    }
    if (task.dueAt && !Number.isFinite(task.dueAt.getTime())) {
      throw new InvalidScheduleError(`Task ${task.id} has an invalid finish date`);
    }
    taskById.set(task.id, task);
  }

  if (!taskById.has(triggerTaskId)) throw new InvalidScheduleError("Trigger task not found");

  const successors = new Map<string, string[]>();
  const indegree = new Map<string, number>();
  for (const task of tasks) {
    successors.set(task.id, []);
    indegree.set(task.id, 0);
  }
  for (const task of tasks) {
    for (const dependencyId of task.dependencyIds) {
      if (!taskById.has(dependencyId)) {
        throw new InvalidScheduleError(`Task ${task.id} references unknown dependency ${dependencyId}`);
      }
      successors.get(dependencyId)?.push(task.id);
      indegree.set(task.id, (indegree.get(task.id) ?? 0) + 1);
    }
  }

  const topologicalQueue = tasks.filter((task) => indegree.get(task.id) === 0).map((task) => task.id);
  const topologicalOrder: string[] = [];
  for (let cursor = 0; cursor < topologicalQueue.length; cursor += 1) {
    const id = topologicalQueue[cursor];
    if (!id) continue;
    topologicalOrder.push(id);
    for (const successorId of successors.get(id) ?? []) {
      const nextIndegree = (indegree.get(successorId) ?? 0) - 1;
      indegree.set(successorId, nextIndegree);
      if (nextIndegree === 0) topologicalQueue.push(successorId);
    }
  }
  if (topologicalOrder.length !== tasks.length) throw new ScheduleCycleError();

  const impacted = new Set<string>();
  const visited = new Set<string>();
  const traversalQueue = [triggerTaskId];
  for (let cursor = 0; cursor < traversalQueue.length; cursor += 1) {
    const id = traversalQueue[cursor];
    if (!id || visited.has(id)) continue;
    visited.add(id);
    const task = taskById.get(id);
    if (task && task.status !== "done") impacted.add(id);
    traversalQueue.push(...(successors.get(id) ?? []));
  }

  const oldDates: ReplanResult["oldDates"] = {};
  const revisedDates: ReplanResult["revisedDates"] = {};
  for (const task of tasks) {
    oldDates[task.id] = serializeDates(task.startAt, task.dueAt);
    revisedDates[task.id] = oldDates[task.id];
  }

  for (const id of topologicalOrder) {
    const task = taskById.get(id);
    if (!task || !impacted.has(id) || task.status === "done" || task.manuallyConstrained) continue;

    let earliestStart = task.startAt ? new Date(task.startAt) : new Date();
    for (const dependencyId of task.dependencyIds) {
      const dependencyFinish = revisedDates[dependencyId]?.dueAt;
      if (!dependencyFinish) continue;
      const candidateStart = normalizeWorkStart(new Date(dependencyFinish));
      if (candidateStart > earliestStart) earliestStart = candidateStart;
    }
    earliestStart = normalizeWorkStart(earliestStart);
    if (id === triggerTaskId) earliestStart = startAfterDelay(earliestStart, delayHours);

    const finish = addWorkingHours(earliestStart, task.remainingHours);
    revisedDates[id] = serializeDates(earliestStart, finish);
  }

  let projectCompletion: Date | null = null;
  for (const task of tasks) {
    if (task.status === "done") continue;
    const finish = revisedDates[task.id]?.dueAt;
    if (!finish) continue;
    const finishDate = new Date(finish);
    if (!projectCompletion || finishDate > projectCompletion) projectCompletion = finishDate;
  }

  return {
    impactedTaskIds: tasks.filter((task) => impacted.has(task.id)).map((task) => task.id),
    revisedDates,
    oldDates,
    projectCompletionAt: projectCompletion?.toISOString() ?? null,
    assumptions: [
      "Durations and delay are measured in productive hours",
      "Working hours are 09:00-17:00 UTC, Monday through Friday",
      "Dependencies are finish-to-start with no additional lag",
      "Completed and manually constrained task dates are preserved",
    ],
  };
}
