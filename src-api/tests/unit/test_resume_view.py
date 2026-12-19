"""The resume as the admin app shows it: marked, escaped, and the same as the PDF without marks.

Every value the template prints is written through one function; with marks it is wrapped in
`<span data-edit="experience.0.title">`. Invented people only.
"""
import json
import random
import re
from html.parser import HTMLParser
from pathlib import Path

import pytest

from app.services import content_rules, resume_generator
from app.services.resume_generator import (
    VALID_THEMES,
    VIEW_CSS,
    build_trim_prompt,
    content_from_answer,
    render_resume_html,
    render_resume_view,
    stored_content,
)
from tests.unit.test_resume_recorded import BASICS, CONTENT

RECORDED = Path(__file__).parent / "recorded_resumes"
SECTIONS = ("experience", "skills", "education", "certifications", "projects", "publications", "awards", "languages")


class _Head(HTMLParser):
    """The first element inside <head>."""

    def __init__(self):
        super().__init__()
        self.first_in_head: str | None = None
        self._in_head = False

    def handle_starttag(self, tag, attrs):
        if tag == "head":
            self._in_head = True
        elif self._in_head and self.first_in_head is None:
            self.first_in_head = tag


def marks_of(html: str) -> list[tuple[str, str]]:
    """Every `data-edit` span's path and text. A span never holds another mark."""
    found = []
    for match in re.finditer(r'<span data-edit="([^"]*)"(?: data-with="[^"]*")?>(.*?)</span>', html, re.DOTALL):
        assert "<" not in match.group(2), "a mark holds a tag"
        found.append((match.group(1), match.group(2)))
    return found


def unmarked(html: str) -> str:
    """The page without its marks: the opening tag and its own closing tag go, nothing else."""
    return re.sub(r'<span data-edit="[^"]*"(?: data-with="[^"]*")?>(.*?)</span>', r"\1", html, flags=re.DOTALL)


def without_the_views_additions(html: str) -> str:
    html = re.sub(r'<meta http-equiv="Content-Security-Policy"[^>]*>', "", html, count=1)
    return html.replace(f"\n    <style>{VIEW_CSS}</style>", "", 1)


def walk(content: dict, path: str):
    """The value at 'experience.0.bullets.1' in the content; None when it is not there."""
    value: object = content
    for part in path.split("."):
        if isinstance(value, dict):
            value = value.get(part)
        elif isinstance(value, list) and part.isdigit() and int(part) < len(value):
            value = value[int(part)]
        else:
            return None
    return value


def unescape(text: str) -> str:
    import html as html_lib

    return html_lib.unescape(text)


FULL = {
    "basics": {**BASICS},
    "summary": "Builds dependable internal platforms.",
    "experience": [
        {"company": "Northwind Works", "title": "Lead Engineer", "start_date": "2021-03", "bullets": ["Led the move.", "Cut deploys."]},
        {"company": "Harbor Light Labs", "title": "Software Engineer", "start_date": "2017-06", "end_date": "2021-02", "bullets": ["Built billing."]},
        {"title": "Consultant", "start_date": "2015", "end_date": "2016"},
        {"company": "Only Company"},
    ],
    "skills": [{"category": "Languages", "items": ["Python", "Go"]}, {"items": ["Make"]}],
    "education": [{"institution": "Lakeside University", "degree": "BSc", "end_date": "2015"}, {"institution": "Only Uni"}],
    "certifications": [{"name": "Cloud Practitioner", "issuer": "Example Cloud", "date": "2020"}],
    "projects": [{"name": "Tidepool", "description": "A small queue.", "technologies": ["Go", "SQL"]}],
    "publications": [{"title": "Small queues", "venue": "Example Journal", "date": "2019"}],
    "awards": [{"title": "Engineering Award", "issuer": "Northwind Works", "date": "2022"}],
    "languages": [{"language": "English", "proficiency": "Native"}],
}

# Positions at one company, stored in an order that is not the order shown, one of them under
# its own (really different) name, a non-entry before them, and a group set by hand.
GROUPED = {
    "basics": {"name": "Jordan Example"},
    "experience": [
        None,
        {"company": "Acme", "title": "Early", "start_date": "2010", "end_date": "2012", "bullets": ["a"]},
        {"company": "Acme", "title": "Current", "start_date": "2019", "bullets": ["b", "c"]},
        {"company": "Acme Inc.", "title": "Middle", "start_date": "2013", "end_date": "2018"},
        {"company": "Acme Labs", "title": "Merged by hand", "start_date": "2012", "end_date": "2013", "employer_group": "g"},
        {"company": "Acme", "title": "Grouped too", "start_date": "2008", "end_date": "2009", "employer_group": "g"},
        "not an entry",
        {"company": "Beta", "title": "Elsewhere", "start_date": "2000", "end_date": "2001"},
    ],
}


# --- the same as without marks ---------------------------------------------------------------


@pytest.mark.parametrize("theme", VALID_THEMES)
def test_marks_stripped_give_exactly_the_recorded_page(theme):
    marked = render_resume_html(CONTENT, BASICS, theme, marks=True)
    assert marked != (RECORDED / f"{theme}.html").read_text()
    assert unmarked(marked) == (RECORDED / f"{theme}.html").read_text()


@pytest.mark.parametrize("theme", VALID_THEMES)
@pytest.mark.parametrize("content", [FULL, GROUPED], ids=["full", "grouped"])
def test_without_marks_nothing_changes_and_stripping_the_marks_gives_that_page(theme, content):
    plain = render_resume_html(content, content["basics"], theme)
    assert "data-edit" not in plain
    assert unmarked(render_resume_html(content, content["basics"], theme, marks=True)) == plain
    assert without_the_views_additions(unmarked(render_resume_view(content, theme))) == plain


@pytest.mark.parametrize("theme", VALID_THEMES)
def test_the_view_has_the_policy_first_in_the_head_and_its_own_style_last(theme):
    html = render_resume_view(FULL, theme)
    parser = _Head()
    parser.feed(html)
    assert parser.first_in_head == "meta"
    head = html[html.index("<head>") : html.index("</head>")]
    assert head.startswith('<head><meta http-equiv="Content-Security-Policy" content="default-src \'none\';')
    assert "base-uri 'none'; form-action 'none'" in head
    assert "script-src" not in head and "'unsafe-eval'" not in head
    assert head.rstrip().endswith(f"<style>{VIEW_CSS}</style>")
    assert "0.6in 0.7in" in VIEW_CSS and "max-width: 8.5in" in VIEW_CSS
    # the page itself carries no script and no other policy
    assert "<script" not in html.lower()
    assert html.count("Content-Security-Policy") == 1


# --- every mark leads to what is printed in it -------------------------------------------------


def check_marks(content: dict, theme: str) -> list[tuple[str, str]]:
    marks = marks_of(render_resume_view(content, theme))
    assert marks
    for path, text in marks:
        value = walk(content, path)
        printed = unescape(text)
        if value is None or value == "":
            assert (path.endswith("basics.name") and printed == "Name") or (
                path.endswith(".end_date") and printed == "Present"
            ), (path, printed)
        elif path.startswith("experience.") and path.endswith(".company") and isinstance(value, str):
            assert printed == value.strip(), path  # a company's heading is printed trimmed
        else:
            assert printed == value, (path, printed, value)
    return marks


@pytest.mark.parametrize("theme", VALID_THEMES)
def test_every_mark_leads_to_the_value_printed_in_it(theme):
    check_marks(FULL, theme)
    check_marks(GROUPED, theme)


def test_every_known_field_with_something_in_it_has_a_mark():
    marks = {path for path, _ in check_marks(FULL, "plain")}
    leaves = set()
    for name, section in content_rules.RESUME.items():
        value = FULL.get(name)
        if section.kind == "text":
            leaves.add(name)
        elif section.kind == "dict":
            leaves |= {f"{name}.{field}" for field, text in value.items() if text}
        else:
            for i, entry in enumerate(value):
                for field, kind in section.fields.items():
                    if field not in entry:
                        continue
                    if kind == "list":
                        leaves |= {f"{name}.{i}.{field}.{j}" for j in range(len(entry[field]))}
                    elif kind == "text":
                        leaves.add(f"{name}.{i}.{field}")
    assert leaves - marks == set()
    assert not any("employer_group" in path for path in marks)


def test_paths_use_the_contents_own_names_and_places_not_the_order_shown():
    marks = dict(check_marks(GROUPED, "plain"))
    # the entry before it is not an entry, and it still counts: the first position is at 1
    assert marks["experience.2.title"] == "Current"
    assert marks["experience.1.title"] == "Early"
    assert marks["experience.7.title"] == "Elsewhere"
    assert [p for p in marks if p.startswith("experience.0") or p.startswith("experience.6")] == []
    # printed in the order shown: Acme's three (newest first), the hand-made group's two, then Beta
    shown = [p for p, _ in marks_of(render_resume_view(GROUPED, "plain")) if p.endswith(".title")]
    assert shown == ["experience.2.title", "experience.3.title", "experience.1.title", "experience.4.title", "experience.5.title", "experience.7.title"]


def test_a_companys_heading_is_marked_with_the_position_whose_name_it_is():
    content = {
        "experience": [
            {"company": "Acme", "title": "Early", "start_date": "2010", "end_date": "2012"},
            {"title": "No name", "start_date": "2020", "employer_group": "g"},
            {"company": "Acme", "title": "Late", "start_date": "2013", "end_date": "2016", "employer_group": "g"},
        ]
    }
    html = render_resume_view(content, "plain")
    # the heading's name is on the first position shown that has one: index 2 (index 1 has none)
    assert '<div class="employer-name"><span data-edit="experience.2.company">Acme</span></div>' in html
    check_marks({"basics": {"name": "N"}, **content}, "plain")


def test_a_position_under_its_own_company_name_is_marked_where_it_is_printed():
    html = render_resume_view(GROUPED, "plain")
    assert '<span class="entry-subtitle"><span data-edit="experience.3.company">Acme Inc.</span></span>' not in html  # same company: not repeated
    assert 'data-edit="experience.4.company">Acme Labs</span>' in html  # a different name, merged by hand: says its own
    assert html.count("employer-name") >= 1


def test_a_fallback_is_marked_as_the_field_really_printed():
    content = {
        "experience": [{"company": "Only Company"}, {"title": "Only Title", "start_date": "2020"}],
        "education": [{"institution": "Only Uni"}, {"degree": "Only Degree"}],
    }
    marks = dict(check_marks({"basics": {}, **content}, "plain"))
    assert marks["experience.0.company"] == "Only Company"
    assert marks["experience.1.title"] == "Only Title"
    assert marks["education.0.institution"] == "Only Uni"
    assert marks["education.1.degree"] == "Only Degree"
    assert marks["basics.name"] == "Name"  # an empty name still shows where to type it
    assert marks["experience.1.end_date"] == "Present"


def test_dates_are_two_marks_and_the_dash_is_outside_them():
    html = render_resume_view({"experience": [{"company": "A", "title": "T", "start_date": "2019", "end_date": "2020"}]}, "plain")
    assert '<span data-edit="experience.0.start_date">2019</span> – <span data-edit="experience.0.end_date">2020</span>' in html


def test_skills_and_technologies_are_one_mark_each_with_the_same_commas():
    html = render_resume_view(FULL, "plain")
    assert '<span data-edit="skills.0.items.0">Python</span>, <span data-edit="skills.0.items.1">Go</span>' in html
    assert '<span data-edit="projects.0.technologies.0">Go</span>, <span data-edit="projects.0.technologies.1">SQL</span>' in html
    assert "Python, Go" in render_resume_html(FULL, FULL["basics"], "plain")
    # section titles, colons and the dash stay outside
    assert '<span class="label"><span data-edit="skills.0.category">Languages</span>:</span>' in html
    assert '<div class="section-title">Skills</div>' in html


# --- nothing typed runs ------------------------------------------------------------------------

HOSTILE = [
    "<script>alert(1)</script>",
    "<img src=x onerror=alert(1)>",
    "</style><b>x",
    'a "double" quote and \'single\'',
    "{{ 7*7 }}",
    "{% if 1 %}x{% endif %}",
]


def hostile_content(payload: str) -> dict:
    content: dict = {}
    for name, section in content_rules.RESUME.items():
        if section.kind == "text":
            content[name] = payload
            continue

        def entry():
            return {f: ([payload, payload] if kind == "list" else payload) for f, kind in section.fields.items() if kind != "group"}

        content[name] = entry() if section.kind == "dict" else [entry(), entry()]
    return content


@pytest.mark.parametrize("theme", VALID_THEMES)
@pytest.mark.parametrize("payload", HOSTILE)
def test_what_is_typed_in_every_field_comes_back_escaped_with_and_without_marks(theme, payload):
    content = hostile_content(payload)
    for html in (
        render_resume_html(content, content["basics"], theme),
        render_resume_html(content, content["basics"], theme, marks=True),
        render_resume_view(content, theme),
    ):
        body = html[html.index("<body") :]
        assert "<script" not in html.lower()
        assert "<img" not in html and "<b>x" not in body
        assert html.count("<style>") == html.count("</style>")
        assert (payload in body) == payload.startswith("{")  # a template's syntax is only text; the rest is escaped
        assert unescape(body).count(payload) > 10  # printed as text, all of them
        assert "49" not in body
    for path, _ in marks_of(render_resume_view(content, theme)):
        assert re.fullmatch(r"[a-z_]+(\.\d+)?(\.[a-z_]+)?(\.\d+)?", path), path


def test_no_style_is_closed_early_by_what_is_typed():
    content = hostile_content("</style><script>alert(1)</script>")
    html = render_resume_view(content, "plain")
    assert html.count("<style>") == html.count("</style>")
    assert "<script" not in html


# --- what the model answered -------------------------------------------------------------------

PROFILE = {
    "basics": {"name": "Wren Halloway", "title": "Engineer", "email": "wren@example.com", "photo": "https://example.com/p.png"},
    "experience": [
        {"company": "Acme", "title": "Lead", "start_date": "2020", "employer_group": "mine"},
        {"company": "Beta Labs", "title": "Engineer", "start_date": "2015", "end_date": "2020", "employer_group": "mine"},
    ],
}


def test_an_answer_with_a_number_for_a_date_a_text_for_a_list_its_own_basics_and_group():
    answer = {
        "basics": {"name": "Somebody Else", "email": "other@example.com"},
        "summary": "A summary.",
        "experience": [
            {"company": "Acme", "title": "Lead", "start_date": 2020, "bullets": "Led a team.", "employer_group": "made-up"},
            {"company": "Beta Labs", "title": "Engineer", "start_date": "2015", "end_date": 2020.0, "bullets": ["Built."]},
        ],
        "certifications": [{"name": "Cert", "date": 2019}],
        "skills": ["Python", "Go"],
    }
    content = content_from_answer(answer, PROFILE)
    assert content["basics"] == {"name": "Wren Halloway", "title": "Engineer", "email": "wren@example.com"}
    assert list(content)[0] == "basics"
    lead, engineer = content["experience"]
    assert lead["start_date"] == "2020" and lead["bullets"] == ["Led a team."]
    assert engineer["end_date"] == "2020"
    # the profile's grouping, not the model's: the two are one employer, by the profile's hand
    assert lead["employer_group"] == engineer["employer_group"] != "made-up"
    assert content["certifications"] == [{"name": "Cert", "date": "2019"}]
    assert content["skills"] == [{"items": ["Python", "Go"]}]
    assert "Somebody" not in json.dumps(content)
    assert content_rules.shape("resume", content) == content


def test_a_group_the_model_made_up_goes_also_when_the_profile_has_no_positions():
    answer = {"experience": [{"company": "Acme", "title": "Lead", "employer_group": "made-up"}]}
    for profile in ({"basics": {"name": "A"}}, {"basics": {"name": "A"}, "experience": []}, {"experience": "text"}, None):
        content = content_from_answer(answer, profile)
        assert "employer_group" not in content["experience"][0]


def test_an_answer_with_nothing_usable_raises_without_the_persons_text():
    for answer in (None, "text", [], 5, {}, {"basics": {"name": "X"}}, {"experience": [], "summary": " "}, {"experience": [{"junk": 1}]}):
        with pytest.raises(ValueError) as caught:
            content_from_answer(answer, PROFILE)
        assert "Wren" not in str(caught.value) and "example.com" not in str(caught.value)


def test_stored_content_of_an_older_row_is_completed_and_of_a_newer_one_is_not():
    old = {"basics": {"name": "The Model's"}, "summary": "S", "experience": [{"company": "Acme", "title": "Lead", "start_date": 2020, "bullets": "x"}]}
    opened = stored_content(old, 0, PROFILE)
    assert opened["basics"]["name"] == "Wren Halloway"
    assert opened["experience"][0]["employer_group"] == "original-0"
    assert opened["experience"][0]["start_date"] == "2020"
    assert old["basics"]["name"] == "The Model's"  # what was stored is left alone

    own = {"basics": {"name": "Edited Name"}, "experience": [{"company": "Acme", "start_date": 2020, "employer_group": "kept"}]}
    kept = stored_content(own, 1, {"basics": {"name": "Profile Name"}})
    assert kept == {"basics": {"name": "Edited Name"}, "experience": [{"company": "Acme", "start_date": "2020", "employer_group": "kept"}]}


def test_stored_content_never_raises():
    for stored in (None, "x", 5, [], {"experience": 5}, {"summary": {"a": 1}}):
        for revision in (0, 1, 7):
            for profile in (None, {}, {"basics": 5, "experience": {"a": 1}}, PROFILE):
                assert isinstance(stored_content(stored, revision, profile), dict)


def test_the_trim_prompt_holds_neither_the_name_nor_the_email_nor_a_group():
    content = content_from_answer(
        {"summary": "A summary.", "experience": [{"company": "Acme", "title": "Lead", "bullets": ["x"]}]}, PROFILE
    )
    assert content["basics"] and content["experience"][0]["employer_group"]
    prompt = json.dumps(build_trim_prompt(content, 3, 2))
    for secret in ("Wren", "Halloway", "wren@example.com", "employer_group", "original-", "basics"):
        assert secret not in prompt
    assert "A summary." in prompt
    assert content["basics"]  # the content itself was not changed


def test_an_empty_value_of_a_draft_is_marked_so_that_the_cursor_finds_it():
    draft = {
        "experience": [{"title": "Engineer", "bullets": ["One", ""]}],
        "skills": [{"items": ["Go", ""]}],
        "certifications": [{}],
    }
    html = render_resume_view(draft, "plain")
    for path in ("experience.0.bullets.1", "skills.0.items.1", "certifications.0.name"):
        assert f'<span data-edit="{path}"></span>' in html, path
    assert ">None<" not in html


def test_the_view_leaves_the_themes_colour_border_and_padding_on_the_body():
    # The sheet's margins go around the body, as the PDF's do.
    body = re.search(r"body \{([^}]*)\}", resume_generator.VIEW_CSS).group(1)
    assert not re.search("background|padding|border|margin", body)


GROUPS_WITHOUT_ITEMS = [
    {"category": "Leadership", "items": []},
    {"category": "Leadership", "items": [None]},
    {"category": "Leadership", "items": [""]},
    {"category": "Leadership"},
    {"category": "Leadership", "items": None},
]


@pytest.mark.parametrize("group", GROUPS_WITHOUT_ITEMS)
def test_a_skill_group_without_items_is_printed_and_never_breaks_the_page(group):
    content = {"basics": {"name": "Jordan Example"}, "skills": [group, {"category": "Tools", "items": ["Git"]}]}
    drafts = [content_rules.normalise("resume", content), content_rules.shape("resume", content)]
    drafts.append(content_rules.check("resume", content))
    drafts.append(stored_content(content, 0, {"basics": {"name": "Jordan Example"}}))
    for draft in drafts:
        for html in (render_resume_view(draft, "plain"), render_resume_html(draft, draft["basics"], "plain")):
            assert "Leadership" in html and "Git" in html
            assert "method" not in html


def test_whatever_a_model_answers_can_be_rendered_after_it_is_brought_into_shape():
    rng = random.Random(14)
    fields = ["category", "items", "name", "title", "company", "bullets", "date", "end_date", "technologies", "issuer"]
    odd = [None, "", " ", "Text", 2019, 3.5, True, [], [None], [""], ["a", 1], {}, {"name": "Python"}, [{"text": "Led"}], {"a": ["b"]}]
    sections = [s for s in content_rules.RESUME if s != "basics"]
    for _ in range(400):
        answer = {
            s: rng.choice([rng.choice(odd), [{f: rng.choice(odd) for f in rng.sample(fields, 4)} for _ in range(2)]])
            for s in rng.sample(sections, 4)
        }
        draft = content_rules.normalise("resume", answer)
        render_resume_view(draft, "plain")
        render_resume_html(draft, {}, "plain")
