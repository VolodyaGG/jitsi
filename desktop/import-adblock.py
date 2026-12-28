"""Convert the unconditional network rules from the installed AdBlock package."""
import json
import re
import sys
from pathlib import Path

source, local_rules, output = map(Path, sys.argv[1:])
manifest = json.loads((source / "manifest.json").read_text())
rules = json.loads(local_rules.read_text())
entries = set()
for resource in manifest["declarative_net_request"]["rule_resources"]:
    if not resource["enabled"]:
        continue
    for rule in json.loads((source / resource["path"]).read_text()):
        condition = rule["condition"]
        action = rule["action"]["type"]
        if condition.keys() != {"urlFilter"} or action not in {"block", "allow", "allowAllRequests"}:
            continue
        match = re.fullmatch(r"\|\|([a-z0-9.-]+)(\^|/[a-zA-Z0-9._/-]+)", condition["urlFilter"])
        if match:
            domain, suffix = match.groups()
            entries.add((action != "block", domain, suffix))

for allow, domain, suffix in sorted(entries):
    pattern = r"^https?://([a-z0-9-]+[.])*" + domain.replace(".", "[.]")
    pattern += "[:/]" if suffix == "^" else suffix.replace(".", "[.]")
    action = "ignore-previous-rules" if allow else "block"
    rules.append({"trigger": {"url-filter": pattern}, "action": {"type": action}})

output.write_text(json.dumps(rules, separators=(",", ":")) + "\n")
print(f"AdBlock {manifest['version']}: {len(entries)} network rules converted for WebKit")
