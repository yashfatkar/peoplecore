"""Payroll engine. Exact decimal arithmetic only, and each amount carries a sentence that explains it.

The rules are practice rules for made-up data. They are not the tax or labour law of any country.
"""
from decimal import ROUND_HALF_UP, Decimal, localcontext
from typing import Annotated, Literal

from pydantic import BaseModel, Field, field_validator, model_validator

Money = Annotated[Decimal, Field(ge=0, le=Decimal("99999999.99"), max_digits=12, decimal_places=2)]
Kind = Literal["earning", "deduction"]


class Rules(BaseModel):
    dayDivisor: Literal["calendar", "working"] = "calendar"
    overtimeRate: Decimal = Field(default=Decimal("1.5"), ge=1, le=3)
    overtimeAfterMinutes: int = 30  # already applied by the API when it adds up overtime
    maxOvertimeMinutesPerDay: int = 240  # same
    hoursPerDay: Decimal = Field(default=Decimal("8"), ge=1, le=12)
    rounding: Literal["0.01", "1"] = "0.01"


class Component(BaseModel):
    name: str
    kind: Kind
    method: Literal["fixed", "percent_of_basic"]
    value: Money
    maxAmount: Money | None = None


class Adjustment(BaseModel):
    label: str
    kind: Kind
    amount: Money


class Employee(BaseModel):
    id: str
    code: str
    name: str
    basic: Money
    calendarDays: int = Field(ge=28, le=31)
    employedCalendarDays: int = Field(ge=0, le=31)
    workingDays: int = Field(ge=0, le=31)
    employedWorkingDays: int = Field(ge=0, le=31)
    unpaidDays: Decimal = Field(default=Decimal(0), ge=0, le=31)
    overtimeMinutes: int = Field(default=0, ge=0, le=31 * 24 * 60)
    adjustments: list[Adjustment] = []

    @field_validator("basic", mode="before")
    @classmethod
    def exact(cls, value):
        if isinstance(value, float):
            raise ValueError("send money as text, not as a floating-point number")
        return value

    @model_validator(mode="after")
    def days_fit(self):
        if self.employedCalendarDays > self.calendarDays or self.employedWorkingDays > self.workingDays:
            raise ValueError("employed days are more than the days in the month")
        return self


class PayrollRequest(BaseModel):
    rules: Rules = Rules()
    components: list[Component] = []
    employees: list[Employee] = Field(max_length=5000)


def number(value: Decimal) -> str:
    """7.50 -> 7.5 and 30.00 -> 30, for sentences."""
    text = f"{value:f}"
    return text.rstrip("0").rstrip(".") if "." in text else text


def payslip(e: Employee, rules: Rules, components: list[Component]) -> dict:
    unit = Decimal(rules.rounding)

    def rounded(value: Decimal) -> Decimal:
        # Halves always go up (0.125 -> 0.13). Each line is rounded once, and totals add rounded lines,
        # so the payslip always adds up exactly.
        return value.quantize(unit, ROUND_HALF_UP).quantize(Decimal("0.01"))

    calendar = rules.dayDivisor == "calendar"
    month, employed = (e.calendarDays, e.employedCalendarDays) if calendar else (e.workingDays, e.employedWorkingDays)
    paid = max(employed - e.unpaidDays, Decimal(0))
    share = paid / month if month else Decimal(0)
    whole = paid == month
    days = "full month" if whole else f"{number(paid)} of {month} {'days' if calendar else 'working days'}"

    lines: list[dict] = []

    def add(name: str, kind: Kind, amount: Decimal, how: str) -> Decimal:
        amount = rounded(amount)
        if amount:
            lines.append({"name": name, "kind": kind, "amount": amount, "how": how})
        return amount

    basic = add("Basic pay", "earning", e.basic * share, f"{e.basic} × {days}" if not whole else f"{e.basic} for the full month")
    for c in components:
        if c.kind == "deduction" and not basic:
            continue
        if c.method == "percent_of_basic":
            amount, how = basic * c.value / 100, f"{number(c.value)}% of basic pay {basic}"
        elif c.kind == "earning":
            amount, how = c.value * share, f"{c.value} × {days}" if not whole else f"{c.value} for the full month"
        else:
            amount, how = c.value, "fixed amount each month"
        if c.maxAmount is not None and amount > c.maxAmount:
            amount, how = c.maxAmount, f"{how}, limited to {c.maxAmount}"
        add(c.name, c.kind, amount, how)
    if e.overtimeMinutes and e.workingDays:
        hourly = e.basic / e.workingDays / rules.hoursPerDay
        add("Overtime", "earning", hourly * e.overtimeMinutes / 60 * rules.overtimeRate,
            f"{e.overtimeMinutes // 60} h {e.overtimeMinutes % 60} min × {rounded(hourly)} an hour × {number(rules.overtimeRate)}")
    for a in e.adjustments:
        add(a.label, a.kind, a.amount, "one-time change")

    gross = sum((x["amount"] for x in lines if x["kind"] == "earning"), Decimal("0.00"))
    deductions = sum((x["amount"] for x in lines if x["kind"] == "deduction"), Decimal("0.00"))
    if deductions > gross:
        raise ValueError(f"Deductions for {e.name} ({e.code}) are higher than the pay. Lower a deduction or a one-time change.")
    return {"employeeId": e.id, "gross": f"{gross:.2f}", "deductions": f"{deductions:.2f}", "net": f"{gross - deductions:.2f}",
            "lines": [{**x, "amount": f"{x['amount']:.2f}"} for x in lines],
            "facts": {"paidDays": number(paid), "monthDays": month, "unpaidDays": number(e.unpaidDays), "overtimeMinutes": e.overtimeMinutes}}


def calculate(req: PayrollRequest) -> dict:
    with localcontext() as context:
        context.prec = 40
        return {"payslips": [payslip(e, req.rules, req.components) for e in req.employees]}
