"""Workforce reports from dates only. No names or pay ever reach this file."""
from calendar import monthrange
from datetime import date, timedelta

from pydantic import BaseModel, Field


class Person(BaseModel):
    joined: date
    left: date | None = None
    department: str
    weekdays: list[int]
    present: list[date] = []
    late: list[date] = []
    away: list[date] = []


class LeaveTotal(BaseModel):
    type: str
    allowed: float
    used: float


class WorkforceRequest(BaseModel):
    today: date
    start: date
    people: list[Person] = Field(max_length=20_000)
    holidays: list[date] = []
    leave: list[LeaveTotal] = []


def share(part: float, whole: float) -> float | None:
    return round(part / whole, 4) if whole else None


def workforce(req: WorkforceRequest) -> dict:
    holidays = set(req.holidays)
    months, first = [], req.start.replace(day=1)
    while first <= req.today:
        last = first.replace(day=monthrange(first.year, first.month)[1])
        at_start = sum(p.joined < first and (p.left is None or p.left >= first) for p in req.people)
        at_end = sum(p.joined <= min(last, req.today) and (p.left is None or p.left > min(last, req.today)) for p in req.people)
        joined = sum(first <= p.joined <= min(last, req.today) for p in req.people)
        left = sum(p.left is not None and first <= p.left <= min(last, req.today) for p in req.people)
        expected = present = late = 0
        until = min(last, req.today - timedelta(days=1))  # today is not finished, so it is not counted
        for p in req.people:
            begin, end = max(first, p.joined), min(until, p.left or until)
            here, slow, away = set(p.present), set(p.late), set(p.away)
            for n in range((end - begin).days + 1):
                d = begin + timedelta(days=n)
                if d.isoweekday() in p.weekdays and d not in holidays and d not in away:
                    expected += 1
                    present += d in here
                    late += d in slow
        months.append({"month": f"{first:%Y-%m}", "headcount": at_end, "joined": joined, "left": left, "attrition": share(left, (at_start + at_end) / 2),
                       "expectedDays": expected, "presentDays": present, "attendance": share(present, expected), "lateStarts": late})
        first = last + timedelta(days=1)
    here_now = [p for p in req.people if p.joined <= req.today and (p.left is None or p.left > req.today)]
    departments: dict[str, int] = {}
    for p in here_now:
        departments[p.department] = departments.get(p.department, 0) + 1
    return {
        "months": months,
        "departments": [{"name": k, "people": v} for k, v in sorted(departments.items(), key=lambda x: (-x[1], x[0]))],
        "leave": [{**x.model_dump(), "share": share(x.used, x.allowed)} for x in req.leave],
        "explanations": [
            "Headcount: people employed on the last day of the month (or today).",
            "Attrition: people who left in the month ÷ the average of headcount at the start and end of the month.",
            "Attendance: days with a clock-in ÷ expected working days. Weekends, holidays and approved leave are not expected. Today is not counted.",
            "Late: a start more than 10 minutes after the shift begins.",
            "Leave used: approved days ÷ days allowed this year, for people who still work here.",
        ],
    }
