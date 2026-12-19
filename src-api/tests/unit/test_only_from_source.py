"""What the resume call makes up beside the source of chosen documents is dropped; what it
only writes differently is kept (resume_generator.only_from_source). Invented data only."""

import pytest

from app.services.resume_generator import only_from_source

SOURCE = {
    "experience": [{"company": "Meridian Health Trust", "title": "Software Engineer"}],
    "education": [{"degree": "BSc", "field": "Physics"}, {"institution": "Tarnby College", "degree": "Diploma"}],
}


@pytest.mark.parametrize(
    ("section", "entry", "kept"),
    [
        ("education", {"degree": "BSc Physics"}, True),
        ("education", {"institution": "Tarnby College, Denmark", "degree": "BSc in Something"}, True),
        ("education", {"institution": "North Haven University", "degree": "MA History"}, False),
        ("experience", {"company": "Meridian Health Trust, Leeds", "title": "Engineer of software"}, True),
        ("experience", {"company": {"name": "Meridian Health Trust"}, "title": "Programmer"}, True),
        ("experience", {"company": "MHT", "title": "Senior Software Engineer"}, True),
        ("experience", {"company": "Acme", "title": "Software Engineer"}, False),  # the posting's company
        ("experience", {"company": "Elsewhere", "title": "Baker"}, False),
    ],
)
@pytest.mark.parametrize("as_list", [True, False])
def test_an_entry_is_kept_when_one_of_its_names_is_like_the_sources(section, entry, kept, as_list):
    answer, dropped = only_from_source({section: [entry] if as_list else entry}, SOURCE, "Acme Ltd")
    assert (len(answer[section]), dropped) == ((1, 0) if kept else (0, 1))


def test_the_postings_company_is_kept_when_the_source_has_it():
    answer, dropped = only_from_source(
        {"experience": [{"company": "Meridian Health Trust", "title": "Lead"}]}, SOURCE, "Meridian Health Trust"
    )
    assert len(answer["experience"]) == 1 and dropped == 0


def test_a_section_the_source_has_nothing_for_goes_but_summary_and_skills():
    answer, dropped = only_from_source({"summary": "S", "skills": ["Python"], "awards": [{"title": "Invented"}]}, SOURCE)
    assert answer == {"summary": "S", "skills": ["Python"]} and dropped == 1


@pytest.mark.parametrize("odd", [None, [], "x", {"experience": 3}, {"education": [None, 1, []]}, {"experience": {"company": []}}])
def test_an_odd_answer_never_raises(odd):
    only_from_source(odd, SOURCE)
    only_from_source(odd, {"experience": "x", "education": None})
