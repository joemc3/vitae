"""What a resume's or a site's own content may hold (app/services/content_rules.py).

normalise never refuses, shape refuses what a draft cannot be, check is what a person saves.
Invented people only.
"""
import copy
import json
import random
import typing

import pytest

from app.services import content_rules, employers, section_rules
from app.services.content_rules import ContentRefused, check, lost_sections, normalise, shape
from app.services.profile_transform import transform_profile_for_generator

KINDS = ("resume", "site")


def refused(kind, content) -> list[dict]:
    with pytest.raises(ContentRefused) as caught:
        shape(kind, content)
    return caught.value.problems


# --- normalise -------------------------------------------------------------------------------


def test_something_that_is_not_an_object_is_nothing():
    for kind in KINDS:
        for value in (None, "text", 5, 1.5, True, [], [{"summary": "x"}], float("nan")):
            assert normalise(kind, value) == {}


def test_unknown_keys_are_left_out_at_the_top_and_in_entries():
    content = {
        "summary": "S",
        "volunteer": [{"organization": "Food bank"}],  # not a resume's
        "extra": 1,
        "experience": [{"company": "Acme", "mood": "x", "highlights": ["not a resume's"]}],
    }
    assert normalise("resume", content) == {"summary": "S", "experience": [{"company": "Acme"}]}


def test_numbers_become_text_and_nan_and_booleans_do_not():
    entry = {"company": "A", "start_date": 2019, "end_date": 2019.0, "title": 3.8}
    assert normalise("resume", {"experience": [entry]})["experience"] == [
        {"company": "A", "title": "3.8", "start_date": "2019", "end_date": "2019"}
    ]
    odd = {"company": "A", "title": float("nan"), "start_date": float("inf"), "end_date": True}
    assert normalise("resume", {"experience": [odd]})["experience"] == [{"company": "A"}]
    assert normalise("resume", {"summary": 10**5000}) == {}  # more digits than Python prints
    assert normalise("resume", {"summary": False}) == {}


def test_a_list_of_texts_where_one_text_belongs_is_joined_and_a_dict_gives_the_text_in_it():
    assert normalise("resume", {"summary": ["One.", 2, None, ["x"], "Three."]}) == {"summary": "One. 2 Three."}
    assert normalise("resume", {"summary": {"text": "x"}}) == {"summary": "x"}
    assert normalise("resume", {"summary": {"unknown": "x"}}) == {}
    assert normalise("resume", {"summary": [{"a": 1}, None]}) == {}


def test_a_text_where_a_list_of_texts_belongs_is_a_list_of_one():
    content = {"experience": [{"company": "A", "bullets": "Did it."}], "skills": [{"items": 5}]}
    result = normalise("resume", content)
    assert result["experience"][0]["bullets"] == ["Did it."]
    assert result["skills"] == [{"items": ["5"]}]
    # a dict or a list of lists is no line
    assert normalise("resume", {"skills": [{"items": [{"a": 1}, ["x"], "ok", None, True]}]}) == {
        "skills": [{"items": ["ok"]}]
    }


def test_one_dict_where_a_list_of_entries_belongs_is_a_list_of_one_entry():
    assert normalise("resume", {"education": {"institution": "Lakeside", "degree": "BSc"}}) == {
        "education": [{"institution": "Lakeside", "degree": "BSc"}]
    }
    assert normalise("site", {"experience": {"company": "Acme"}}) == {"experience": [{"company": "Acme"}]}


def test_a_text_where_an_entry_belongs_is_its_main_field():
    content = {
        "certifications": ["Cloud Practitioner"],
        "projects": "Tidepool",
        "languages": ["French", 7],
        "publications": ["Small queues"],
        "awards": ["Award"],
        "education": ["BSc"],
        "experience": ["Acme", {"company": "Real"}],  # a lone text is no company
    }
    result = normalise("resume", content)
    assert result["certifications"] == [{"name": "Cloud Practitioner"}]
    assert result["projects"] == [{"name": "Tidepool"}]
    assert result["languages"] == [{"language": "French"}, {"language": "7"}]
    assert result["publications"] == [{"title": "Small queues"}]
    assert result["awards"] == [{"title": "Award"}]
    assert result["education"] == [{"degree": "BSc"}]
    assert result["experience"] == [{"company": "Real"}]
    assert normalise("site", {"volunteer": ["Food bank"]}) == {}


def test_skills_given_as_a_plain_list_of_texts_are_one_entry_at_the_place_of_the_first():
    content = {"skills": [{"category": "Tools", "items": ["Make"]}, "Python", {"items": ["Go"]}, "Rust", 3]}
    assert normalise("resume", content)["skills"] == [
        {"category": "Tools", "items": ["Make"]},
        {"items": ["Python", "Rust", "3"]},
        {"items": ["Go"]},
    ]
    assert normalise("resume", {"skills": "Python"}) == {"skills": [{"items": ["Python"]}]}


def test_nul_and_half_characters_are_removed_and_texts_are_otherwise_left_alone():
    result = normalise("resume", {"summary": "  a\x00b\ud800c  ", "experience": [{"company": " Acme ", "bullets": ["\x00", " x "]}]})
    assert result == {"summary": "  abc  ", "experience": [{"company": " Acme ", "bullets": [" x "]}]}


def test_blank_things_are_missing_and_what_is_empty_is_left_out():
    content = {
        "summary": "   ",
        "basics": {"name": "", "title": None},
        "experience": [{"company": "  ", "bullets": [], "title": None}, {}, None, {"company": "A"}],
        "skills": [],
        "awards": [{"date": None}],
    }
    assert normalise("resume", content) == {"experience": [{"company": "A"}]}


def test_current_is_kept_when_it_is_a_bool_or_clearly_says_yes():
    def current(value):
        entry = normalise("site", {"experience": [{"company": "A", "current": value}]})["experience"][0]
        return entry.get("current", "dropped")

    assert [current(v) for v in (True, False, "true", "Yes", " TRUE ", 1, 1.0, "1")] == [
        True, False, True, True, True, True, True, True,
    ]
    assert [current(v) for v in ("false", "no", 0, 2, None, [], {}, "maybe")] == ["dropped"] * 8


def test_a_group_is_kept_only_as_a_non_blank_text_and_alone_it_is_an_empty_entry():
    kept = normalise("resume", {"experience": [{"company": "A", "employer_group": "mine"}]})
    assert kept["experience"] == [{"company": "A", "employer_group": "mine"}]
    for group in ("  ", 5, ["x"], None, "x" * 65):
        assert normalise("resume", {"experience": [{"company": "A", "employer_group": group}]})["experience"] == [{"company": "A"}]
    assert normalise("resume", {"experience": [{"employer_group": "mine"}]}) == {}
    assert normalise("site", {"experience": [{"current": True, "employer_group": "g"}]}) == {}


def test_the_input_is_not_changed():
    content = {"summary": ["a", "b"], "experience": [{"company": 5, "bullets": "x", "junk": 1}], "skills": ["a"]}
    before = copy.deepcopy(content)
    normalise("resume", content)
    assert content == before


# --- what each kind knows --------------------------------------------------------------------


def test_a_resume_knows_what_its_template_prints():
    spec = content_rules.RESUME
    assert list(spec["basics"].fields) == ["name", "title", "email", "phone", "location", "linkedin", "website"]
    assert set(spec) == {
        "basics", "summary", "experience", "skills", "education", "certifications",
        "projects", "publications", "awards", "languages",
    }
    assert spec["experience"].fields == {
        "company": "text", "title": "text", "start_date": "text", "end_date": "text",
        "bullets": "list", "employer_group": "group",
    }


def test_a_site_knows_every_field_of_a_profile_but_the_photo_and_the_two_printed_extras():
    site = content_rules.SITE
    assert set(site) == set(section_rules.KNOWN)
    for name, section in site.items():
        expected = set(section_rules.KNOWN[name]) - ({"photo"} if name == "basics" else set())
        expected |= {"experience": {"location"}, "projects": {"url"}}.get(name, set())
        assert set(section.fields) == expected, name
    assert "photo" not in site["basics"].fields
    assert site["projects"].fields["technologies"] == "list" and site["projects"].fields["outcomes"] == "list"


def test_the_kinds_of_a_sites_fields_are_those_of_the_profile_schema():
    """A new list or yes/no field of the profile must not be taken for text."""
    for name, model in section_rules.MODELS.items():
        for field, info in model.model_fields.items():
            if field == "photo":
                continue
            kinds = {typing.get_origin(a) or a for a in typing.get_args(info.annotation)}
            expected = "list" if list in kinds else "bool" if bool in kinds else "group" if field == "employer_group" else "text"
            assert content_rules.SITE[name].fields[field] == expected, (name, field)


class _Spy(dict):
    """A dict that notes the keys read from it, under the name of its section."""

    def __init__(self, section, data, reads):
        super().__init__(data)
        self.section, self.reads = section, reads

    def get(self, key, default=None):
        self.reads.add((self.section, key))
        return super().get(key, default)

    def __getitem__(self, key):
        self.reads.add((self.section, key))
        return super().__getitem__(key)


def _full_profile() -> dict:
    """Every field the site knows, filled in."""
    profile = {}
    for name, section in content_rules.SITE.items():
        entry = {}
        for field, kind in section.fields.items():
            entry[field] = {"list": [f"{name}.{field}.0"], "bool": True, "group": "g", "text": f"{name}.{field}"}[kind]
        profile[name] = entry if section.kind == "dict" else [entry]
    return profile


def test_normalise_keeps_everything_the_generators_transform_reads():
    reads: set = set()
    profile = _full_profile()
    spied = {}
    for name, value in profile.items():
        spied[name] = (
            _Spy(name, value, reads) if isinstance(value, dict) else [_Spy(name, e, reads) for e in value]
        )
    transform_profile_for_generator(spied, "plain", "portfolio", has_resume=True, photo=None)
    assert reads
    for section, key in reads:
        assert key in content_rules.SITE[section].fields or (section, key) == ("basics", "photo"), (section, key)

    # and what it reads from the normalised profile is what it reads from the original
    kept = normalise("site", profile)
    assert set(kept) == set(profile)
    original = transform_profile_for_generator(profile, "plain", "portfolio")
    assert transform_profile_for_generator(kept, "plain", "portfolio") == original
    assert original["workExperience"][0]["location"] == "experience.location"
    assert original["projects"][0]["url"] == "projects.url"
    assert normalise("site", {"basics": {"photo": "https://example.com/p.png", "name": "A"}}) == {"basics": {"name": "A"}}


# --- the properties, over many odd values ------------------------------------------------------


def _text(rng):
    return rng.choice(["", " ", "x", " padded ", "a\x00b", "\ud800", "😀", "é" * 70, "true", "2019", "1", "x" * 70])


def _odd(rng, depth=0):
    options = ["none", "bool", "int", "float", "text", "text"]
    if depth < 4:
        options += ["list", "dict", "dict"]
    kind = rng.choice(options)
    if kind == "none":
        return None
    if kind == "bool":
        return rng.choice([True, False])
    if kind == "int":
        return rng.choice([0, 1, 2019, -3, 10**30])
    if kind == "float":
        return rng.choice([0.0, 1.0, 2019.0, 3.8, float("nan"), float("inf"), -float("inf"), 1e300])
    if kind == "text":
        return _text(rng)
    if kind == "list":
        return [_odd(rng, depth + 1) for _ in range(rng.randint(0, 4))]
    return {rng.choice(["name", "company", "items", "bullets", "x", "current", "employer_group", "title"]): _odd(rng, depth + 1) for _ in range(rng.randint(0, 4))}


def _random_content(rng, kind) -> object:
    if rng.random() < 0.05:
        return _odd(rng)
    content = {}
    for name, section in content_rules.SPECS[kind].items():
        if rng.random() < 0.3:
            continue
        if rng.random() < 0.25:
            content[name] = _odd(rng)
        elif section.kind == "text":
            content[name] = _odd(rng, 3)
        else:
            def entry():
                return {f: _odd(rng, 2) for f in section.fields if rng.random() < 0.7} | ({"junk": 1} if rng.random() < 0.3 else {})
            content[name] = entry() if section.kind == "dict" else [entry() if rng.random() < 0.8 else _odd(rng, 2) for _ in range(rng.randint(0, 3))]
    return content


@pytest.mark.parametrize("kind", KINDS)
def test_normalise_never_raises_changes_nothing_given_and_gives_the_same_twice_and_shape_accepts_it(kind):
    rng = random.Random(20261218)
    for _ in range(1500):
        content = _random_content(rng, kind)
        before = copy.deepcopy(content)
        once = normalise(kind, content)
        assert repr(content) == repr(before)  # repr: nan is not equal to itself
        assert normalise(kind, once) == once
        assert shape(kind, once) == once
        json.dumps(once, ensure_ascii=False).encode("utf-8")  # no half character is left
        json.dumps(once, allow_nan=False)  # nor a NaN


def test_deep_nesting_is_no_harm_to_any_of_the_three():
    deep: object = "x"
    for _ in range(50_000):
        deep = [deep]
    nested = {"a": deep}
    for _ in range(50_000):
        nested = {"a": nested}
    for kind in KINDS:
        content = {"summary": deep, "experience": [{"company": "A", "bullets": deep, "x": nested}], "basics": nested, "skills": deep}
        assert normalise(kind, content) == {"experience": [{"company": "A"}]}
        assert refused(kind, content)  # a list where a text belongs
        with pytest.raises(ContentRefused):
            check(kind, content)
    assert shape("resume", {"summary": "ok", "junk": nested}) == {"summary": "ok"}


# --- shape -------------------------------------------------------------------------------------


def test_shape_keeps_everything_that_is_known_including_what_is_empty():
    draft = {
        "basics": {"name": "Jane Doe", "title": "", "photo": "x"},
        "summary": "",
        "experience": [
            {"company": "Acme", "bullets": ["a", "", " b "], "employer_group": "g", "junk": 1},
            {},
            None,
        ],
        "skills": [{"category": " ", "items": []}],
        "extra": [1],
    }
    assert shape("resume", draft) == {
        "basics": {"name": "Jane Doe", "title": ""},
        "summary": "",
        "experience": [{"company": "Acme", "bullets": ["a", "", " b "], "employer_group": "g"}, {}, {}],
        "skills": [{"category": " ", "items": []}],
    }
    assert shape("resume", {"summary": None, "experience": None}) == {}
    assert shape("site", {"basics": {"photo": "x", "summary": "S"}})["basics"] == {"summary": "S"}


def test_shape_refuses_the_wrong_type_at_each_level_with_places():
    assert refused("resume", "text")[0]["loc"] == []
    problems = refused(
        "resume",
        {
            "basics": "Jane",
            "summary": 5,
            "experience": {"company": "A"},
            "skills": [{"items": "Python", "category": ["x"]}, "Go"],
            "education": [{"institution": {"a": 1}}],
            "awards": [{"title": "T", "date": 2019}],
        },
    )
    assert {tuple(p["loc"]) for p in problems} == {
        ("basics",), ("summary",), ("experience",), ("skills", 0, "items"), ("skills", 0, "category"),
        ("skills", 1), ("education", 0, "institution"), ("awards", 0, "date"),
    }
    lines = refused("resume", {"experience": [{"company": "A", "bullets": ["ok", 5, ["x"]]}]})
    assert [p["loc"] for p in lines] == [["experience", 0, "bullets", 1], ["experience", 0, "bullets", 2]]
    assert refused("site", {"experience": [{"current": "yes"}]})[0]["loc"] == ["experience", 0, "current"]


def test_shape_refuses_nul_and_half_characters_and_a_long_group_and_too_much():
    for bad in ("a\x00b", "half\ud83d"):
        problems = refused("resume", {"experience": [{"company": "A", "bullets": ["fine", bad]}], "summary": bad})
        assert [p["loc"] for p in problems] == [["summary"], ["experience", 0, "bullets", 1]]
        assert all(p["msg"] == section_rules.MSG_CHARACTER for p in problems)
    assert refused("resume", {"experience": [{"company": "A", "employer_group": "x" * 65}]})[0]["loc"] == [
        "experience", 0, "employer_group"
    ]
    assert shape("resume", {"experience": [{"company": "A", "employer_group": "x" * employers.MAX_GROUP_LENGTH}]})
    overhead = len(json.dumps({"summary": ""}).encode())
    room = content_rules.MAX_BYTES - overhead
    big = {"summary": "é" * (room // 2) + "x" * (room % 2)}  # 300,000 bytes exactly
    assert len(json.dumps(big, ensure_ascii=False).encode()) == content_rules.MAX_BYTES
    assert shape("resume", big) == big
    problems = refused("resume", {"summary": big["summary"] + "x"})
    assert problems == [{"loc": [], "msg": content_rules.MSG_TOO_BIG}]
    # unknown keys are not stored, so they do not count
    assert shape("resume", {"summary": "ok", "junk": "x" * 400_000}) == {"summary": "ok"}


def test_a_refusal_never_holds_the_text_that_was_typed():
    secret = "Wren-Halloway-7731"
    problems = refused("resume", {"summary": [secret], "experience": [{"company": {secret: 1}}, secret], "skills": secret})
    assert secret not in json.dumps(problems)
    problems = refused("resume", {"summary": secret + "\x00"})
    assert secret not in json.dumps(problems)


def test_a_list_of_wrong_things_is_not_answered_in_full():
    assert len(refused("resume", {"experience": [5] * 1000})) == content_rules.MAX_PROBLEMS


# --- check -------------------------------------------------------------------------------------


def test_check_trims_and_drops_what_is_blank_and_what_is_empty():
    draft = {
        "basics": {"name": "  Jane Doe ", "title": "  ", "email": " jane@example.com"},
        "summary": " \n ",
        "experience": [
            {"company": " Acme ", "bullets": ["  a ", "", "  "], "employer_group": " mine "},
            {"company": " ", "bullets": [""], "employer_group": "g"},
            {},
            {"title": "Lead", "end_date": "  2020 "},
        ],
        "skills": [{"category": "", "items": ["", " "]}],
        "awards": [],
        "languages": [{"language": " French "}],
    }
    assert check("resume", draft) == {
        "basics": {"name": "Jane Doe", "email": "jane@example.com"},
        "experience": [
            {"company": "Acme", "bullets": ["a"], "employer_group": "mine"},
            {"title": "Lead", "end_date": "2020"},
        ],
        "languages": [{"language": "French"}],
    }


def test_check_needs_a_name_for_a_resume_and_for_nothing_else():
    for draft in ({"summary": "x"}, {"basics": {"name": "  "}}, {"basics": {"title": "x"}}):
        with pytest.raises(ContentRefused) as caught:
            check("resume", draft)
        assert caught.value.problems == [{"loc": ["basics", "name"], "msg": section_rules.MSG_NAME}]
    assert check("site", {"summary": "x"}) == {}
    assert check("site", {"basics": {"name": " "}}) == {}


def test_check_gives_shapes_problems_first_and_never_changes_dates():
    with pytest.raises(ContentRefused) as caught:
        check("resume", {"basics": {"name": "A"}, "experience": [{"start_date": 2019}]})
    assert caught.value.problems[0]["loc"] == ["experience", 0, "start_date"]
    kept = check("resume", {"basics": {"name": "A"}, "experience": [{"company": "A", "start_date": "last spring"}]})
    assert kept["experience"][0]["start_date"] == "last spring"


@pytest.mark.parametrize("kind", KINDS)
def test_what_check_returns_is_a_fixed_point(kind):
    rng = random.Random(7)
    done = 0
    for _ in range(600):
        content = normalise(kind, _random_content(rng, kind))
        if kind == "resume":
            content.setdefault("basics", {})["name"] = "Jane Doe"
        once = check(kind, content)
        assert check(kind, once) == once
        assert shape(kind, once) == once
        done += 1
    assert done == 600


# --- Shapes models use, and what is lost ---------------------------------------------------


def test_text_wrapped_in_an_object_and_skills_by_category_are_read():
    assert normalise("site", {"skills": {"Languages": ["Python", "Go"], "Tools": "Git"}})["skills"] == [
        {"category": "Languages", "items": ["Python", "Go"]},
        {"category": "Tools", "items": ["Git"]},
    ]
    assert normalise("site", {"skills": [{"category": "Languages", "items": [{"name": "Python"}]}]})["skills"] == [
        {"category": "Languages", "items": ["Python"]}
    ]
    entry = {"title": "Engineer", "highlights": [{"text": "Led"}, {"unknown": "x"}]}
    assert normalise("site", {"experience": [entry]})["experience"] == [{"title": "Engineer", "highlights": ["Led"]}]
    # One group given without a list is still one group.
    assert normalise("resume", {"skills": {"category": "Tools", "items": ["Git"]}})["skills"] == [
        {"category": "Tools", "items": ["Git"]}
    ]


@pytest.mark.parametrize("word", ["present", "Present", "current", "ongoing", "yes", True])
def test_a_position_that_is_still_held_stays_so(word):
    assert normalise("site", {"experience": [{"title": "Engineer", "current": word}]})["experience"][0]["current"] is True


def test_lost_sections_names_what_said_something_and_is_gone():
    raw = {
        "experience": ["a sentence"],
        "skills": [{"level": {"deep": ["x"]}}],
        "awards": [{"title": ""}, {}, None],
        "projects": [{"name": "Tidepool"}],
        "unknown": ["x"],
    }
    assert sorted(lost_sections("site", raw, normalise("site", raw))) == ["experience", "skills"]
    assert lost_sections("site", ["x"], {}) == []
