"""The admin app's profile type has every field the server's profile has.

A field the Profile page does not know is a field it cannot show, and it goes into the
public site all the same: Publications, Awards, Volunteer and Languages once did.
"""

import re
import types
from pathlib import Path
from typing import get_args

from app.schemas.profile import ProfileData

ROOT = Path(__file__).resolve().parents[3]

# Fields the page handles on its own, not as part of the profile's form: the photo has an
# upload button and an address of its own.
SET_ELSEWHERE = {"Basics": {"photo"}}


def typescript_interfaces() -> dict[str, dict[str, bool]]:
    """Each interface's fields, with whether each is a list."""
    source = (ROOT / "src-ui/src/types/api.ts").read_text()
    return {
        name: {field: bool(re.search(r"\[\]", kind)) for field, kind in re.findall(r"(\w+)\??:\s*([^;]+);", body)}
        for name, body in re.findall(r"export interface (\w+) \{([^}]*)\}", source)
    }


def section_model(annotation):
    """The model class inside `Model | None` or `list[Model] | None`, and whether it is a list."""
    [inner] = [a for a in get_args(annotation) if a is not types.NoneType]
    items = get_args(inner)
    return (items[0], True) if items else (inner, False)


def test_the_admin_app_knows_every_field_of_every_profile_section():
    interfaces = typescript_interfaces()
    profile = interfaces["ProfileData"]
    assert set(profile) == set(ProfileData.model_fields)

    for section, field in ProfileData.model_fields.items():
        model, is_list = section_model(field.annotation)
        assert profile[section] == is_list, section
        known = interfaces[model.__name__]
        server = set(model.model_fields)
        assert not set(known) - server, f"{model.__name__}: the app has fields the server does not"
        missing = server - set(known) - SET_ELSEWHERE.get(model.__name__, set())
        assert not missing, f"{model.__name__}: the app does not know {sorted(missing)}"
