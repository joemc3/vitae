"""A container started from the API image must install and download nothing.

These read the files, so they are quick and need no network. `make check-image`
and the deploy workflow start the real image.
"""

import ast
import json
import re
from pathlib import Path

import pytest
import yaml

ROOT = Path(__file__).resolve().parents[3]
COMPOSE_FILES = ["docker-compose.prod.yml", "docker-compose.yml"]
SWITCHES = {"UV_NO_SYNC": "1", "LITELLM_LOCAL_MODEL_COST_MAP": "True"}
# A package manager other than a plain `uv run`, or `uv run` told to add something.
INSTALLS = re.compile(
    r"\b(pip3?|npm|npx|apt|apt-get|uvx)\b|\buv( -\S+)* (sync|pip|add|lock|tool)\b|--(sync|with|refresh|upgrade)\b|\buv run -w\b"
)


def dockerfile_instructions() -> list[str]:
    text = (ROOT / "src-api/Dockerfile").read_text()
    lines = [line for line in text.splitlines() if not line.lstrip().startswith("#")]
    return [line.strip() for line in "\n".join(lines).replace("\\\n", " ").splitlines() if line.strip()]


def api_image_services() -> dict[str, dict]:
    services = {}
    for name in COMPOSE_FILES:
        for service_name, service in yaml.safe_load((ROOT / name).read_text())["services"].items():
            build = service.get("build")
            built_here = isinstance(build, dict) and build.get("dockerfile") == "src-api/Dockerfile"
            if built_here or "/vitae-api:" in service.get("image", ""):
                services[service_name] = service
    return services


def start_commands() -> list[str]:
    commands = []
    for line in dockerfile_instructions():
        if line.startswith(("CMD ", "ENTRYPOINT ")):
            value = line.split(" ", 1)[1]
            commands.append(" ".join(json.loads(value)) if value.startswith("[") else value)
    for service in api_image_services().values():
        for value in (service.get("command"), service.get("entrypoint"), service.get("healthcheck", {}).get("test")):
            if value:
                commands.append(value if isinstance(value, str) else " ".join(value))
    # What the application itself runs through uv (the migration at start).
    for source in (ROOT / "src-api/app").rglob("*.py"):
        for found in re.findall(r'\[\s*"uv",[^\]]*\]', source.read_text()):
            commands.append(" ".join(ast.literal_eval(found)))
    return commands


def test_the_services_that_run_the_image_are_the_ones_read():
    assert set(api_image_services()) == {"vitae-api", "vitae-worker", "api-dev", "worker-dev"}


@pytest.mark.parametrize("name,value", SWITCHES.items())
def test_the_image_switches_the_start_downloads_off(name, value):
    settings = [line for line in dockerfile_instructions() if line.startswith("ENV ") and name in line]
    assert settings == [f"ENV {name}={value}"]


def test_no_compose_file_sets_the_switches_again():
    for service_name, service in api_image_services().items():
        environment = service.get("environment", {})
        keys = set(environment) if isinstance(environment, dict) else {e.split("=")[0] for e in environment}
        assert not keys & set(SWITCHES), service_name


def test_no_start_command_installs_anything():
    commands = start_commands()
    assert any("alembic" in c for c in commands), "the migration command was not found"
    assert [c for c in commands if INSTALLS.search(c)] == []


def test_the_build_installs_the_model_table_it_switches_to():
    runs = [line for line in dockerfile_instructions() if line.startswith("RUN ")]
    [step] = [line for line in runs if "python /tmp/install_model_table.py" in line]
    assert "||" not in step and ";" not in step, "a failure of the table step must fail the build"


def test_the_image_builds_the_page_renderer_after_the_generator_is_in():
    steps = dockerfile_instructions()
    copied = steps.index("COPY src-generator/ generator/")
    built = [i for i, line in enumerate(steps) if "npm run build:view" in line]
    assert len(built) == 1 and built[0] > copied
    assert steps[built[0]].startswith("RUN cd generator && ")


def test_the_renderer_is_where_the_api_looks_for_it():
    from app.config import settings

    assert settings.site_view_dir == f"{settings.generator_dir}/edit-view/dist"
