"""Image build step: put the current LiteLLM model table in place of the package's.

LiteLLM reads what each model accepts, its output limit among it, from a table it
downloads at every start; the copy inside the package is as old as the locked release.
The image downloads nothing at start, so the build installs the current table here and
records where and when it came from.

Run by src-api/Dockerfile with the image's Python. Exits non-zero, which fails the
build, unless the table parses, passes LiteLLM's own integrity check, still gives
output limits for Claude models and loads.

    python install_model_table.py <downloaded file> <address it came from>
"""

import hashlib
import json
import os
import subprocess
import sys
from datetime import datetime, timezone
from importlib.resources import files
from pathlib import Path

# Importing LiteLLM must not download the table: the package's own copy is compared
# against the new one below.
os.environ["LITELLM_LOCAL_MODEL_COST_MAP"] = "True"

from litellm.litellm_core_utils.get_model_cost_map import GetModelCostMap  # noqa: E402

RECORD = Path("/app/model-table.json")


def anthropic_models(table: dict) -> dict:
    """Each Anthropic chat model in the table, with its output limit or None."""
    return {
        name: entry.get("max_output_tokens") or entry.get("max_tokens")
        for name, entry in sorted(table.items())
        if entry.get("litellm_provider") == "anthropic" and entry.get("mode") == "chat"
    }


def main(downloaded: str, source: str) -> None:
    raw = Path(downloaded).read_bytes()
    table = json.loads(raw)
    shipped = GetModelCostMap.load_local_model_cost_map()

    # The check LiteLLM makes on the table it downloads: a minimum count, and not much
    # smaller than the package's own.
    if not GetModelCostMap.validate_model_cost_map(table, backup_model_count=len(shipped)):
        sys.exit(f"The model table from {source} holds implausibly few models; not installed.")

    # A table can be large enough and still say nothing about output limits (entries
    # emptied, a field renamed), which would leave every Claude call at 4096 tokens.
    models, shipped_models = anthropic_models(table), anthropic_models(shipped)
    limited, shipped_limited = sum(map(bool, models.values())), sum(map(bool, shipped_models.values()))
    if limited < shipped_limited / 2:
        sys.exit(
            f"The model table from {source} gives output limits for {limited} Claude models, "
            f"the package's own for {shipped_limited}; not installed."
        )

    Path(str(files("litellm") / "model_prices_and_context_window_backup.json")).write_bytes(raw)

    # Load it the way the application will, in a fresh interpreter.
    subprocess.run(
        [sys.executable, "-c", f"import litellm; assert len(litellm.model_cost) >= {len(table)}"],
        check=True,
    )

    # "added" is what the package's own table did not have, with each model's output
    # limit: the image check picks current models from it without naming one.
    # A new model without a limit is kept, so the check sees that it has none.
    added = {name: limit for name, limit in models.items() if name not in shipped}
    record = {
        "source": source,
        "taken_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "sha256": hashlib.sha256(raw).hexdigest(),
        "models": len(table),
        "package_models": len(shipped),
        "anthropic_models_added": added,
    }
    RECORD.write_text(json.dumps(record, indent=2) + "\n")
    print(f"Installed a table of {len(table)} models (package: {len(shipped)}).")


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2])
