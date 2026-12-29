"""PeopleCore Python service: payroll engine, reports and assistant. It stores nothing: the main API owns all data."""
import hmac
import json
import logging
import os
import time

from fastapi import Depends, FastAPI, Header, HTTPException, Request

from . import ai, analytics, payroll

logging.basicConfig(level=logging.INFO, format="%(message)s")
log = logging.getLogger("peoplecore")
TOKEN = os.environ.get("INTERNAL_TOKEN") or "dev-only-INTERNAL_TOKEN-not-for-real-use"
if os.environ.get("NODE_ENV") == "production" and TOKEN.startswith("dev-only"):
    raise RuntimeError("INTERNAL_TOKEN must be set")


def only_our_api(x_internal_token: str = Header(default="")):
    if not hmac.compare_digest(x_internal_token.encode(), TOKEN.encode()):
        raise HTTPException(401, "This service only answers the PeopleCore API.")


app = FastAPI(title="PeopleCore intelligence", version="1.0.0")
private = [Depends(only_our_api)]


@app.middleware("http")
async def log_request(request: Request, call_next):
    start = time.perf_counter()
    response = await call_next(request)
    if request.url.path != "/health":
        log.info(json.dumps({"requestId": request.headers.get("x-request-id"), "path": request.url.path, "status": response.status_code,
                             "ms": round((time.perf_counter() - start) * 1000)}))
    return response


@app.get("/health")
def health():
    return {"status": "ok"}


@app.get("/ready")
def ready():
    return {"status": "ok", "provider": ai.get_provider().name}


@app.post("/payroll/calculate", dependencies=private)
def calculate_payroll(req: payroll.PayrollRequest):
    try:
        return payroll.calculate(req)
    except ValueError as error:
        raise HTTPException(400, str(error)) from error


@app.post("/analytics/workforce", dependencies=private)
def workforce(req: analytics.WorkforceRequest):
    return analytics.workforce(req)


@app.post("/ai/answer", dependencies=private)
async def ai_answer(req: ai.AskRequest, provider=Depends(ai.get_provider)):
    return await ai.answer(req, provider)


@app.post("/ai/plan", dependencies=private)
async def ai_plan(req: ai.PlanRequest, provider=Depends(ai.get_provider)):
    return await ai.plan(req, provider)
