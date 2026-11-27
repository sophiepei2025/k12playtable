#!/usr/bin/env python3
"""Upload data/activities.json (354+ records) to Cloudflare D1 via REST API.

Usage:
  export CLOUDFLARE_ACCOUNT_ID="your_account_id"
  export CLOUDFLARE_API_TOKEN="your_api_token"
  python3 scripts/upload_to_cloudflare_d1.py

Or simply run:
  python3 scripts/upload_to_cloudflare_d1.py
and paste your Account ID & API Token when prompted.
"""
import getpass
import json
import os
import sys
import urllib.error
import urllib.request

DB_NAME = "k12playtable"
DATA_PATH = os.path.join(os.path.dirname(__file__), "..", "data", "activities.json")
BATCH_SIZE = 5  # D1 limits bound SQL parameters to 100 per statement (5 * 16 = 80 <= 100)


def cf_request(method: str, path: str, token: str, body: dict | None = None) -> dict:
    url = f"https://api.cloudflare.com/client/v4{path}"
    data = json.dumps(body).encode("utf-8") if body is not None else None
    req = urllib.request.Request(
        url,
        data=data,
        method=method,
        headers={
            "Authorization": f"Bearer {token}",
            "Content-Type": "application/json",
            "User-Agent": "k12playtable-d1-uploader/1.0",
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=30) as resp:
            parsed = json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        err_body = e.read().decode("utf-8", errors="replace")
        raise RuntimeError(f"Cloudflare API HTTP {e.code} on {method} {path}: {err_body}") from e
    if not parsed.get("success"):
        raise RuntimeError(f"Cloudflare API error on {method} {path}: {parsed.get('errors')}")
    return parsed


def ensure_database(account_id: str, token: str) -> str:
    res = cf_request("GET", f"/accounts/{account_id}/d1/database?name={DB_NAME}", token)
    for db in res.get("result", []):
        if db.get("name") == DB_NAME:
            print(f"Found existing D1 database: {DB_NAME} ({db['uuid']})")
            return db["uuid"]
    created = cf_request(
        "POST",
        f"/accounts/{account_id}/d1/database",
        token,
        {"name": DB_NAME, "primary_location_hint": "enam"},
    )
    uuid = created["result"]["uuid"]
    print(f"Created D1 database: {DB_NAME} ({uuid})")
    return uuid


def d1_query(account_id: str, db_id: str, token: str, sql: str, params: list | None = None) -> dict:
    payload: dict = {"sql": sql}
    if params is not None:
        payload["params"] = params
    return cf_request("POST", f"/accounts/{account_id}/d1/database/{db_id}/query", token, payload)


def main() -> None:
    account_id = os.environ.get("CLOUDFLARE_ACCOUNT_ID", "").strip().strip("\"'")
    if not account_id:
        account_id = input("Cloudflare Account ID: ").strip().strip("\"'")
    token = os.environ.get("CLOUDFLARE_API_TOKEN", "").strip().strip("\"'")
    if not token:
        token = getpass.getpass("Cloudflare API Token (hidden): ").strip().strip("\"'")

    if not account_id or not token:
        print("Account ID and API Token are required.", file=sys.stderr)
        sys.exit(1)

    with open(DATA_PATH, "r", encoding="utf-8") as f:
        activities = json.load(f)
    print(f"Loaded {len(activities)} activities from {os.path.relpath(DATA_PATH)}")

    db_id = ensure_database(account_id, token)

    schema_sql = """
    CREATE TABLE IF NOT EXISTS activities (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      category TEXT,
      environment TEXT,
      commitment TEXT,
      country TEXT,
      area TEXT,
      city TEXT,
      status TEXT NOT NULL DEFAULT 'active',
      fee_type TEXT,
      aid TEXT,
      selectivity TEXT,
      app_deadline TEXT,
      last_verified TEXT,
      link TEXT NOT NULL,
      data_json TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_activities_country ON activities(country);
    CREATE INDEX IF NOT EXISTS idx_activities_status ON activities(status);
    CREATE INDEX IF NOT EXISTS idx_activities_env ON activities(environment);
    """
    for stmt in [s.strip() for s in schema_sql.strip().split(";") if s.strip()]:
        d1_query(account_id, db_id, token, stmt)
    print("Schema & indexes ready.")

    cols = [
        "id", "name", "category", "environment", "commitment",
        "country", "area", "city", "status", "fee_type", "aid",
        "selectivity", "app_deadline", "last_verified", "link", "data_json",
    ]
    placeholders = ", ".join(["?"] * len(cols))

    for i in range(0, len(activities), BATCH_SIZE):
        chunk = activities[i : i + BATCH_SIZE]
        values_sql = ", ".join([f"({placeholders})"] * len(chunk))
        sql = f"INSERT OR REPLACE INTO activities ({', '.join(cols)}) VALUES {values_sql}"
        params: list = []
        for a in chunk:
            region = a.get("region") or {}
            dates = a.get("dates") or {}
            params.extend([
                a["id"],
                a["name"],
                a.get("category"),
                a.get("environment"),
                a.get("commitment"),
                region.get("country"),
                region.get("area"),
                region.get("city"),
                a.get("status", "active"),
                a.get("fee_type"),
                a.get("aid"),
                a.get("selectivity"),
                dates.get("app_deadline"),
                a.get("last_verified"),
                a["link"],
                json.dumps(a, ensure_ascii=False),
            ])
        d1_query(account_id, db_id, token, sql, params)
        print(f"  Uploaded {min(i + BATCH_SIZE, len(activities))} / {len(activities)}")

    verify = d1_query(account_id, db_id, token, "SELECT COUNT(*) AS total FROM activities")
    total = verify["result"][0]["results"][0]["total"]
    print(f"Done! Cloudflare D1 '{DB_NAME}' ({db_id}) now has {total} activities.")


if __name__ == "__main__":
    main()
