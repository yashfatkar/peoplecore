import asyncio
import json
import time
from datetime import date
from decimal import Decimal
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app import ai
from app.analytics import Person, WorkforceRequest, workforce
from app.main import TOKEN, app
from app.payroll import Employee, PayrollRequest, calculate

client = TestClient(app, headers={"x-internal-token": TOKEN})
SAMPLE = json.loads((Path(__file__).parents[2] / "samples/payroll-example.json").read_text())


def test_other_callers_are_refused():
    assert TestClient(app).post("/payroll/calculate", json=SAMPLE["input"]).status_code == 401


# ── Payroll ───────────────────────────────────────────────────────────────
def test_sample_matches_the_hand_calculation():
    res = client.post("/payroll/calculate", json=SAMPLE["input"])
    assert res.status_code == 200
    assert res.json() == SAMPLE["output"]


def person(**k):
    return {"id": "1", "code": "E1", "name": "Asha", "basic": "31000.00", "calendarDays": 31, "employedCalendarDays": 31, "workingDays": 22, "employedWorkingDays": 22, **k}


def slip(components=(), rules=None, **k):
    return calculate(PayrollRequest(rules=rules or {}, components=list(components), employees=[person(**k)]))["payslips"][0]


def test_halves_round_up_and_lines_add_up():
    part = {"name": "Part", "kind": "deduction", "method": "percent_of_basic", "value": "0.50"}
    assert slip([part], basic="1.00")["deductions"] == "0.01"  # 0.005 goes up; binary floats would give 0.00
    assert slip([part], basic="1.00", rules={"rounding": "1"})["deductions"] == "0.00"
    s = slip([{**part, "value": "33.33"}], basic="99.99", employedCalendarDays=17)
    signs = {"earning": 1, "deduction": -1}
    assert sum(signs[x["kind"]] * Decimal(x["amount"]) for x in s["lines"]) == Decimal(s["net"])


def test_february_of_a_leap_year():
    s = slip(basic="29000.00", calendarDays=29, employedCalendarDays=15, workingDays=21, employedWorkingDays=11)
    assert s["gross"] == "15000.00"


def test_unpaid_days_with_each_way_of_counting():
    assert slip(unpaidDays="1.5")["gross"] == "29500.00"
    assert slip(basic="22000.00", unpaidDays="1.5", rules={"dayDivisor": "working"})["gross"] == "20500.00"


def test_overtime_limit_and_one_time_changes():
    assert slip(basic="17600.00", overtimeMinutes=90)["gross"] == "17825.00"  # 100 an hour × 1.5 h × 1.5
    limited = {"name": "Fund", "kind": "deduction", "method": "percent_of_basic", "value": "12.00", "maxAmount": "1800.00"}
    assert slip([limited])["deductions"] == "1800.00"
    assert slip(adjustments=[{"label": "Bonus", "kind": "earning", "amount": "10.10"}])["gross"] == "31010.10"


def test_nobody_gets_less_than_zero():
    fixed = {"name": "Loan", "kind": "deduction", "method": "fixed", "value": "99999.00"}
    res = client.post("/payroll/calculate", json={"components": [fixed], "employees": [person()]})
    assert res.status_code == 400 and "Asha" in res.json()["detail"]
    assert slip([fixed], unpaidDays="31")["net"] == "0.00"


@pytest.mark.parametrize("change", [{"basic": -1}, {"basic": 100.1}, {"basic": "1.001"}, {"calendarDays": 40},
                                    {"employedCalendarDays": 31, "calendarDays": 30}, {"unpaidDays": "-1"}])
def test_bad_input_is_refused(change):
    assert client.post("/payroll/calculate", json={"employees": [person(**change)]}).status_code == 422


def test_two_thousand_payslips_are_quick():
    people = [Employee(**person(id=str(i), basic=f"{20000 + i}.35")) for i in range(2000)]
    start = time.perf_counter()
    assert len(calculate(PayrollRequest(components=SAMPLE["input"]["components"], employees=people))["payslips"]) == 2000
    assert time.perf_counter() - start < 5


# ── Reports ───────────────────────────────────────────────────────────────
def test_workforce_by_hand():
    week = [1, 2, 3, 4, 5]
    people = [
        Person(joined=date(2026, 1, 1), department="A", weekdays=week, present=[date(2026, 12, 1), date(2026, 12, 2), date(2026, 12, 5)],
               late=[date(2026, 12, 1)], away=[date(2026, 12, 3)]),
        Person(joined=date(2026, 1, 1), left=date(2026, 11, 10), department="A", weekdays=week),
        Person(joined=date(2026, 12, 7), department="B", weekdays=week),
    ]
    r = workforce(WorkforceRequest(today=date(2026, 12, 7), start=date(2026, 11, 1), people=people, holidays=[date(2026, 12, 4)]))
    nov, dec = r["months"]
    assert (nov["headcount"], nov["left"], nov["attrition"]) == (1, 1, 0.6667)  # 1 ÷ ((2 + 1) / 2)
    assert (dec["headcount"], dec["joined"], dec["expectedDays"], dec["presentDays"], dec["attendance"], dec["lateStarts"]) == (2, 1, 2, 2, 1.0, 1)
    assert r["departments"] == [{"name": "A", "people": 1}, {"name": "B", "people": 1}]


def test_report_with_no_people():
    r = workforce(WorkforceRequest(today=date(2026, 12, 7), start=date(2026, 12, 1), people=[]))
    assert r["months"][0]["attendance"] is None and r["months"][0]["attrition"] is None


# ── Assistant ─────────────────────────────────────────────────────────────
GOLDEN = json.loads((Path(__file__).parent / "golden.json").read_text())


@pytest.mark.parametrize("case", GOLDEN["cases"], ids=lambda c: c["question"])
def test_golden_questions(case):
    r = client.post("/ai/answer", json={"question": case["question"], "docs": GOLDEN["docs"]}).json()
    assert (r["sources"][0] if r["sources"] else None) == case["expect"]


ITEMS = [ai.Item(key="leave_waiting:1", kind="leave_waiting", text="Esha waits"), ai.Item(key="missing_clock_out:2", kind="missing_clock_out", text="Farhan did not clock out")]


class Broken:
    name = "broken"

    async def answer(self, *_):
        raise RuntimeError

    async def plan(self, *_):
        return ai.Plan(reason="x", steps=[ai.Step(tool="send_reminder", item="somebody-else", subject="Hi", body="Hi")]), 5


def test_model_outage_falls_back():
    docs = [ai.Doc(**d) for d in GOLDEN["docs"]]
    r = asyncio.run(ai.answer(ai.AskRequest(question="Who is my manager?", docs=docs), Broken()))
    assert r["provider"] == "built-in" and r["sources"]


def test_unsafe_plan_is_replaced():
    r = asyncio.run(ai.plan(ai.PlanRequest(period="2026-11", items=ITEMS), Broken()))
    assert r["provider"] == "built-in" and [s["item"] for s in r["steps"]] == ["leave_waiting:1", "missing_clock_out:2"]
