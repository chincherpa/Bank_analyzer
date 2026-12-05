import { describe, test, expect } from "vitest";
import { findSalaryPeriods, periodSeries, mergeSeries, defaultSelection, lastBookingDay, SalaryPeriod } from "./salaryPeriods";

function tx(bookingDay: string, amountCents: number, purpose: string, recipientClean: string | null = "Bertrandt") {
  return { bookingDay, amountCents, purpose, recipientClean };
}

const SALARY = "Lohn/Gehalt 00030482/202608";

function period(startDay: string, endDay: string, overrides: Partial<SalaryPeriod> = {}): SalaryPeriod {
  return {
    id: startDay,
    startDay,
    endDay,
    salaryCents: 351027,
    isSpecialPayment: false,
    isOpen: false,
    label: "",
    ...overrides,
  };
}

describe("findSalaryPeriods", () => {
  const base = [tx("2026-07-29", 351027, SALARY), tx("2026-08-27", 351027, SALARY)];

  test("splits at each Lohn/Gehalt booking; period ends the day before the next salary", () => {
    const periods = findSalaryPeriods(base, "2026-09-10");
    expect(periods).toHaveLength(2);
    expect(periods[0]).toMatchObject({
      id: "2026-08-27",
      startDay: "2026-08-27",
      endDay: "2026-09-10",
      salaryCents: 351027,
      isOpen: true,
      label: "27.08.–10.09.26",
    });
    expect(periods[1]).toMatchObject({
      startDay: "2026-07-29",
      endDay: "2026-08-26",
      isOpen: false,
      label: "29.07.–26.08.26",
    });
  });

  test("Bertrandt reimbursement without Lohn/Gehalt does not start a period", () => {
    const periods = findSalaryPeriods(
      [...base, tx("2026-08-05", 7380, "0530021756/30.9.2025Collum Lutz Sibiu")],
      "2026-09-10"
    );
    expect(periods.map((p) => p.startDay)).toEqual(["2026-08-27", "2026-07-29"]);
  });

  test("negative Bertrandt booking and other recipients are ignored", () => {
    const periods = findSalaryPeriods(
      [
        ...base,
        tx("2026-08-10", -351027, SALARY),
        tx("2026-08-15", 77700, "Lohn/Gehalt Kindergeld", "Familienkasse"),
        tx("2026-08-17", 10800, "Lohn/Gehalt", "greenflags"),
      ],
      "2026-09-10"
    );
    expect(periods.map((p) => p.startDay)).toEqual(["2026-08-27", "2026-07-29"]);
  });

  test("salaries from earlier employers (VAIVA, ASTech) start periods too", () => {
    const periods = findSalaryPeriods(
      [
        tx("2022-05-30", 355000, SALARY, "ASTech GmbH"),
        tx("2022-06-29", 297700, SALARY, "VAIVA GmbH"),
        tx("2022-07-28", 297700, SALARY, "VAIVA GmbH"),
      ],
      "2022-08-10"
    );
    expect(periods.map((p) => p.startDay)).toEqual(["2022-07-28", "2022-06-29", "2022-05-30"]);
    expect(periods[2].endDay).toBe("2022-06-28");
  });

  test("salary days at most 3 days apart merge into one period starting at the first", () => {
    const periods = findSalaryPeriods(
      [
        tx("2022-09-28", 297700, SALARY, "VAIVA GmbH"),
        tx("2022-10-27", 297700, SALARY, "VAIVA GmbH"),
        tx("2022-10-30", 351027, SALARY),
      ],
      "2022-11-10"
    );
    expect(periods.map((p) => p.startDay)).toEqual(["2022-10-27", "2022-09-28"]);
    expect(periods[0].salaryCents).toBe(297700 + 351027);
    expect(periods[1].endDay).toBe("2022-10-26");
  });

  test("salary days 4 days apart stay separate periods", () => {
    const periods = findSalaryPeriods(
      [tx("2022-10-27", 297700, SALARY, "VAIVA GmbH"), tx("2022-10-31", 351027, SALARY)],
      "2022-11-10"
    );
    expect(periods.map((p) => p.startDay)).toEqual(["2022-10-31", "2022-10-27"]);
  });

  test("two salary bookings on the same day form one period with summed salary", () => {
    const periods = findSalaryPeriods([...base, tx("2026-08-27", 10000, SALARY)], "2026-09-10");
    expect(periods).toHaveLength(2);
    expect(periods[0]).toMatchObject({ startDay: "2026-08-27", salaryCents: 361027 });
  });

  test("input order does not matter", () => {
    expect(findSalaryPeriods([...base].reverse(), "2026-09-10")).toEqual(findSalaryPeriods(base, "2026-09-10"));
  });

  test("marks salaries above 1.3x median as special payment", () => {
    const periods = findSalaryPeriods(
      [
        tx("2026-04-28", 351027, SALARY),
        tx("2026-05-27", 351027, SALARY),
        tx("2026-06-29", 507509, SALARY),
        tx("2026-07-29", 351027, SALARY),
      ],
      "2026-08-10"
    );
    expect(periods.filter((p) => p.isSpecialPayment).map((p) => p.startDay)).toEqual(["2026-06-29"]);
  });

  test("label spans both years when the period crosses New Year", () => {
    const periods = findSalaryPeriods(
      [tx("2025-12-23", 366771, SALARY), tx("2026-01-28", 351190, SALARY)],
      "2026-02-10"
    );
    expect(periods.map((p) => p.label)).toEqual(["28.01.–10.02.26", "23.12.25–27.01.26"]);
  });

  test("returns empty list without salary bookings", () => {
    expect(findSalaryPeriods([tx("2026-08-05", 7380, "Erstattung")], "2026-09-10")).toEqual([]);
  });
});

describe("periodSeries", () => {
  const p = period("2026-08-27", "2026-08-30");

  test("running sum starts with day-0 net (salary plus same-day bookings) and carries forward on empty days", () => {
    const points = periodSeries(p, [
      { day: "2026-08-26", netCents: -99999 },
      { day: "2026-08-27", netCents: 351027 - 5000 },
      { day: "2026-08-29", netCents: -20000 },
      { day: "2026-08-31", netCents: -99999 },
    ]);
    expect(points).toEqual([
      { dayIndex: 0, date: "2026-08-27", runningCents: 346027 },
      { dayIndex: 1, date: "2026-08-28", runningCents: 346027 },
      { dayIndex: 2, date: "2026-08-29", runningCents: 326027 },
      { dayIndex: 3, date: "2026-08-30", runningCents: 326027 },
    ]);
  });

  test("income inside the period raises the line", () => {
    const points = periodSeries(p, [
      { day: "2026-08-27", netCents: 351027 },
      { day: "2026-08-29", netCents: 77700 },
    ]);
    expect(points[2].runningCents - points[1].runningCents).toBe(77700);
  });

  test("crosses month boundaries without skipping or repeating days", () => {
    const points = periodSeries(period("2026-02-27", "2026-03-02"), []);
    expect(points.map((pt) => pt.date)).toEqual(["2026-02-27", "2026-02-28", "2026-03-01", "2026-03-02"]);
  });
});

describe("mergeSeries", () => {
  test("rows by dayIndex; shorter series leave undefined, not 0", () => {
    const rows = mergeSeries([
      {
        id: "a",
        points: [
          { dayIndex: 0, date: "2026-08-27", runningCents: 300 },
          { dayIndex: 1, date: "2026-08-28", runningCents: 200 },
          { dayIndex: 2, date: "2026-08-29", runningCents: 100 },
        ],
      },
      {
        id: "b",
        points: [
          { dayIndex: 0, date: "2026-07-29", runningCents: 500 },
          { dayIndex: 1, date: "2026-07-30", runningCents: 400 },
        ],
      },
    ]);
    expect(rows).toHaveLength(3);
    expect(rows[0]).toEqual({ dayIndex: 0, a: 300, b: 500 });
    expect(rows[2].a).toBe(100);
    expect(rows[2].b).toBeUndefined();
  });
});

describe("defaultSelection", () => {
  test("picks the 4 newest periods", () => {
    const six = ["f", "e", "d", "c", "b", "a"].map((id) => period(id, id, { id }));
    expect(defaultSelection(six)).toEqual(["f", "e", "d", "c"]);
    expect(defaultSelection(six.slice(0, 2))).toEqual(["f", "e"]);
  });
});

describe("lastBookingDay", () => {
  test("returns the latest day with bookings so the open period stops where imported data ends", () => {
    expect(
      lastBookingDay(
        [
          { day: "2026-10-28", netCents: 324481 },
          { day: "2026-11-23", netCents: -500 },
          { day: "2026-11-02", netCents: -900 },
        ],
        "2026-12-05"
      )
    ).toBe("2026-11-23");
  });

  test("falls back when there are no bookings", () => {
    expect(lastBookingDay([], "2026-12-05")).toBe("2026-12-05");
  });
});
