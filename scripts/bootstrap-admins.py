"""Create the two initial administrators using private terminal prompts."""
import getpass
import json
import re
import urllib.error
import urllib.request

project = input("Supabase Project URL (https://…supabase.co): ").strip().rstrip("/")
if not re.fullmatch(r"https://[a-z0-9]+\.supabase\.co", project):
    raise SystemExit("Enter the hosted Supabase Project URL.")
secret = getpass.getpass("Supabase service_role JWT: ")
headers = {"apikey": secret, "Authorization": "Bearer " + secret,
           "Content-Type": "application/json"}


def api(path, method="GET", payload=None):
    body = json.dumps(payload).encode() if payload is not None else None
    request = urllib.request.Request(project + path, body, headers, method=method)
    with urllib.request.urlopen(request, timeout=25) as response:
        return json.loads(response.read() or "null")


for username in ("evgego", "kirill"):
    existing = api("/rest/v1/warehouse_users?select=role,enabled&username=eq." + username)
    if existing:
        if existing[0]["role"] != "admin" or not existing[0]["enabled"]:
            raise SystemExit(f"{username}: existing profile must be reviewed in the admin panel.")
        print(f"{username}: active administrator already exists.")
        continue
    password = getpass.getpass(f"Initial password for {username}: ")
    if len(password) < 8 or len(password.encode()) > 72:
        raise SystemExit("Use at least 8 characters and at most 72 bytes.")
    if password != getpass.getpass("Repeat password: "):
        raise SystemExit("Passwords do not match.")
    try:
        user = api("/auth/v1/admin/users", "POST", {
            "email": username + "@razberi.example.com", "password": password,
            "email_confirm": True,
        })
    except urllib.error.HTTPError as error:
        raise SystemExit(f"Auth rejected {username} (HTTP {error.code}).") from None
    try:
        api("/rest/v1/warehouse_users", "POST", {
            "id": user["id"], "username": username, "role": "admin",
        })
    except urllib.error.HTTPError as error:
        if not api("/rest/v1/warehouse_users?select=id&id=eq." + user["id"]):
            api("/auth/v1/admin/users/" + user["id"], "DELETE")
            raise SystemExit(f"Could not activate {username} (HTTP {error.code}).") from None
    print(f"{username}: active administrator created.")
