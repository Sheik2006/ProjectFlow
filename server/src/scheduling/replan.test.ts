import { describe, expect, it } from "vitest";
import {
  addWorkingHours,
  replanFromDelay,
  ScheduleCycleError,
  type ScheduleTask,
} from "./replan.js";

const date = (value: string) => new Date(value);

function makeTask(
  id: string,
  dependencyIds: string[] = [],
  overrides: Partial<ScheduleTask> = {},
): ScheduleTask {
  return {
    id,
    startAt: date("2026-01-05T09:00:00.000Z"),
    dueAt: date("2026-01-05T17:00:00.000Z"),
    remainingHours: 8,
    status: "backlog",
    manuallyConstrained: false,
    dependencyIds,
    assigneeIds: ["user-1"],
    teamId: "team-1",
    ...overrides,
  };
}

describe("working-time arithmetic", () => {
  it("finishes an eight-hour task at the end of its workday", () => {
    expect(addWorkingHours(date("2026-01-05T09:00:00.000Z"), 8).toISOString())
      .toBe("2026-01-05T17:00:00.000Z");
  });

  it("carries work across the daily boundary and skips weekends", () => {
    expect(addWorkingHours(date("2026-01-09T16:00:00.000Z"), 2).toISOString())
      .toBe("2026-01-12T10:00:00.000Z");
    expect(addWorkingHours(date("2026-01-10T10:00:00.000Z"), 8).toISOString())
      .toBe("2026-01-12T17:00:00.000Z");
  });

  it("normalizes a finish at the boundary to the next valid dependent start", () => {
    expect(addWorkingHours(date("2026-01-09T17:00:00.000Z"), 0).toISOString())
      .toBe("2026-01-12T09:00:00.000Z");
  });
});

describe("schedule replanning", () => {
  it("uses the later predecessor finish for a merge across multiple paths", () => {
    const tasks = [
      makeTask("root"),
      makeTask("short", ["root"], { remainingHours: 8 }),
      makeTask("long", ["root"], { remainingHours: 16 }),
      makeTask("merge", ["short", "long"]),
    ];

    const result = replanFromDelay(tasks, "root", 8);

    expect(result.revisedDates.root).toEqual({
      startAt: "2026-01-06T09:00:00.000Z",
      dueAt: "2026-01-06T17:00:00.000Z",
    });
    expect(result.revisedDates.short).toEqual({
      startAt: "2026-01-07T09:00:00.000Z",
      dueAt: "2026-01-07T17:00:00.000Z",
    });
    expect(result.revisedDates.long).toEqual({
      startAt: "2026-01-07T09:00:00.000Z",
      dueAt: "2026-01-08T17:00:00.000Z",
    });
    expect(result.revisedDates.merge).toEqual({
      startAt: "2026-01-09T09:00:00.000Z",
      dueAt: "2026-01-09T17:00:00.000Z",
    });
  });

  it("replans a 100-task multi-team DAG with exact impact, dates and completion", () => {
    const tasks = Array.from({ length: 100 }, (_, index) => {
      const taskNumber = index + 1;
      const id = `task-${String(taskNumber).padStart(3, "0")}`;
      const dependencyIds =
        taskNumber === 1 ? [] :
        taskNumber === 5 ? ["task-003", "task-004"] :
        [`task-${String(taskNumber - 1).padStart(3, "0")}`];
      return makeTask(id, dependencyIds, {
        teamId: `team-${(index % 4) + 1}`,
        assigneeIds: [`user-${(index % 5) + 1}`, `user-${((index + 1) % 5) + 1}`],
      });
    });

    const completedTask = tasks[3];
    if (!completedTask) throw new Error("Missing completed task fixture");
    completedTask.status = "done";
    completedTask.startAt = date("2026-01-05T09:00:00.000Z");
    completedTask.dueAt = date("2026-01-05T17:00:00.000Z");

    const constrainedTask = tasks[7];
    if (!constrainedTask) throw new Error("Missing constrained task fixture");
    constrainedTask.manuallyConstrained = true;
    constrainedTask.startAt = date("2026-01-20T09:00:00.000Z");
    constrainedTask.dueAt = date("2026-01-21T17:00:00.000Z");

    const result = replanFromDelay(tasks, "task-002", 16);
    const expectedImpactedIds = Array.from({ length: 99 }, (_, index) => index + 2)
      .filter((taskNumber) => taskNumber !== 4)
      .map((taskNumber) => `task-${String(taskNumber).padStart(3, "0")}`);

    expect(new Set(tasks.map((task) => task.teamId)).size).toBeGreaterThan(1);
    expect(new Set(tasks.flatMap((task) => task.assigneeIds)).size).toBeGreaterThan(1);
    expect(result.impactedTaskIds).toEqual(expectedImpactedIds);
    expect(result.revisedDates["task-002"]).toEqual({
      startAt: "2026-01-08T09:00:00.000Z",
      dueAt: "2026-01-08T17:00:00.000Z",
    });
    expect(result.revisedDates["task-003"]).toEqual({
      startAt: "2026-01-09T09:00:00.000Z",
      dueAt: "2026-01-09T17:00:00.000Z",
    });
    expect(result.revisedDates["task-005"]).toEqual({
      startAt: "2026-01-12T09:00:00.000Z",
      dueAt: "2026-01-12T17:00:00.000Z",
    });
    expect(result.revisedDates["task-004"]).toEqual(result.oldDates["task-004"]);
    expect(result.revisedDates["task-008"]).toEqual(result.oldDates["task-008"]);
    expect(result.revisedDates["task-009"]).toEqual({
      startAt: "2026-01-22T09:00:00.000Z",
      dueAt: "2026-01-22T17:00:00.000Z",
    });
    expect(result.revisedDates["task-100"]).toEqual({
      startAt: "2026-05-29T09:00:00.000Z",
      dueAt: "2026-05-29T17:00:00.000Z",
    });
    expect(result.projectCompletionAt).toBe("2026-05-29T17:00:00.000Z");
  });

  it("rejects dependency cycles", () => {
    const tasks = [
      makeTask("a", ["b"]),
      makeTask("b", ["a"]),
    ];

    expect(() => replanFromDelay(tasks, "a", 8)).toThrow(ScheduleCycleError);
  });

  it("preserves manually constrained dates and does not impact completed tasks", () => {
    const completed = makeTask("completed", [], { status: "done" });
    const constrained = makeTask("constrained", ["trigger"], {
      manuallyConstrained: true,
      startAt: date("2026-01-20T09:00:00.000Z"),
      dueAt: date("2026-01-20T17:00:00.000Z"),
    });
    const tasks = [makeTask("trigger"), completed, constrained, makeTask("successor", ["constrained"])];

    const result = replanFromDelay(tasks, "trigger", 8);

    expect(result.impactedTaskIds).toEqual(["trigger", "constrained", "successor"]);
    expect(result.revisedDates.completed).toEqual(result.oldDates.completed);
    expect(result.revisedDates.constrained).toEqual(result.oldDates.constrained);
    expect(result.revisedDates.successor).toEqual({
      startAt: "2026-01-21T09:00:00.000Z",
      dueAt: "2026-01-21T17:00:00.000Z",
    });
  });
});
