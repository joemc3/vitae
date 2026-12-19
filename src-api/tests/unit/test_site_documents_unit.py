"""The parts of stage D2 that need no database: what a site's answer may keep of the source, the
words of the scope call, what a row says about its documents, and the time a site job has.
Invented people only."""

from pathlib import Path
from types import SimpleNamespace

from app import worker
from app.services import document_scope, site_service
from app.services.document_scope import RESUME_WORDS, build_messages, site_words
from app.services.resume_generator import only_from_source, with_only_source
from app.services.profile_tailor import TAILOR_TIMEOUT_SECONDS
from app.services.site_generator import BUILD_SECONDS

SOURCE = {
    "basics": {"name": "Odile Brandt", "email": "odile@example.com", "title": "Cartographer", "summary": "Draws maps."},
    "experience": [{"company": "Salt Quay Surveys", "title": "Surveyor", "start_date": "2018"}],
    "education": [{"institution": "Lowmoor College", "degree": "BA Geography"}],
    "projects": [{"name": "Tide Atlas", "description": "An atlas."}],
    "certifications": [{"name": "Chartered Surveyor", "issuer": "Royal Body"}],
    "languages": [{"language": "Dutch", "proficiency": "native"}],
}


def test_a_site_answer_is_held_to_the_source():
    answer = {
        "basics": {"name": "Somebody Else", "email": "x@example.net", "phone": "123", "title": "Principal", "summary": "", "linkedin": "https://x"},
        "experience": [
            {"company": "Salt Quay Surveys", "title": "Surveyor"},
            {"company": "Acme", "title": "Staff Engineer"},
        ],
        "education": [{"institution": "Made Up College", "degree": "PhD"}, {"institution": "Lowmoor College", "degree": "BA"}],
        "projects": [{"name": "Tide Atlas"}, {"name": "Invented Thing"}],
        "certifications": [{"name": "Chartered Surveyor"}, {"name": "Other", "issuer": "Royal Body"}, {"name": "Nope", "issuer": "Nobody"}],
        "languages": [{"language": "Dutch"}, {"language": "Klingon"}],
        "publications": [{"title": "A Paper"}],
        "awards": [{"title": "A Prize"}],
        "volunteer": [{"organization": "Somewhere"}],
        "skills": [{"category": "Craft", "items": ["Mapping"]}],
    }
    kept, dropped = only_from_source(answer, SOURCE, "Acme", kind="site")
    assert kept["basics"] == {"name": "Odile Brandt", "email": "odile@example.com", "title": "Principal", "summary": "Draws maps."}
    assert [e["company"] for e in kept["experience"]] == ["Salt Quay Surveys"]
    assert [e["institution"] for e in kept["education"]] == ["Lowmoor College"]
    assert [e["name"] for e in kept["projects"]] == ["Tide Atlas"]
    assert [e["name"] for e in kept["certifications"]] == ["Chartered Surveyor", "Other"]  # one name is enough
    assert [e["language"] for e in kept["languages"]] == ["Dutch"]
    assert not {"publications", "awards", "volunteer"} & set(kept)
    assert kept["skills"] == answer["skills"]
    assert dropped == 1 + 1 + 1 + 1 + 1 + 1 + 1 + 1


def test_a_site_answer_without_contact_in_the_source_has_none_and_a_missing_title_is_the_sources():
    source = {"basics": {"title": "Cook"}, "experience": [{"company": "Salt Quay", "title": "Cook"}]}
    answer = {"basics": {"name": "Invented", "email": "a@b.example", "summary": "Wrote it."}, "experience": [{"company": "Salt Quay"}]}
    kept, _ = only_from_source(answer, source, None, kind="site")
    assert kept["basics"] == {"title": "Cook", "summary": "Wrote it."}
    kept, _ = only_from_source({"experience": [{"company": "Salt Quay"}]}, {"experience": source["experience"]}, None, kind="site")
    assert "basics" not in kept
    assert only_from_source("not an object", SOURCE, None, kind="site") == ("not an object", 0)


def test_a_resumes_answer_is_held_as_it_always_was():
    answer = {
        "summary": "S",
        "skills": [{"category": "x", "items": ["y"]}],
        "experience": [{"company": "Salt Quay Surveys", "title": "Surveyor"}, {"company": "Acme", "title": "Eng"}],
        "projects": [{"name": "Invented Thing"}],
        "certifications": [{"name": "Chartered Surveyor"}],
    }
    kept, dropped = only_from_source(answer, SOURCE, "Acme")
    # a resume's projects and certificates are not checked by name (only the sections the source lacks go)
    assert [e["company"] for e in kept["experience"]] == ["Salt Quay Surveys"]
    assert kept["projects"] == answer["projects"] and dropped == 1


def test_the_tailoring_prompt_for_a_site_from_documents_says_only_the_source():
    messages = [{"role": "system", "content": "Tailor."}, {"role": "user", "content": "Data."}]
    assert "Use only what this profile says" in with_only_source(messages)[0]["content"]


def test_the_scope_call_for_a_site_never_says_resume_and_a_resume_is_as_before():
    profile, documents = {"experience": []}, [("a.txt", "Text.")]
    site = build_messages(profile, documents, "portfolio site")
    assert "resume" not in " ".join(m["content"] for m in site).lower()
    assert site[0]["content"].startswith("You prepare the source material for one portfolio site.")
    plain = build_messages(profile, documents)
    assert plain == build_messages(profile, documents, "resume")
    assert plain[0]["content"] == document_scope.SYSTEM_PROMPT
    assert plain[0]["content"].startswith("You prepare the source material for one resume.")
    assert RESUME_WORDS.nothing_found == document_scope.MSG_NOTHING_FOUND and RESUME_WORDS.unreadable == document_scope.MSG_UNREADABLE


def test_the_sentences_of_a_site_end_by_what_can_be_done():
    words = site_words("Regenerate the portfolio", "unreadable")
    assert words.nothing_found == (
        "Nothing that belongs on a site was found in the documents you chose, so nothing was published. "
        "Regenerate the portfolio with other documents."
    )
    assert words.unreadable == "unreadable" and "resume" not in words.purpose
    assert document_scope.site_documents_deleted("Make the site again") == (
        "One of the documents this site was to be made from has been deleted, so nothing was published. "
        "Make the site again with a new choice."
    )


def test_site_seconds_hold_two_scope_calls_two_tailoring_calls_and_a_build():
    needed = 2 * document_scope.SCOPE_TIMEOUT_SECONDS + 2 * TAILOR_TIMEOUT_SECONDS + BUILD_SECONDS
    assert needed <= worker.SITE_SECONDS


def _site(**values):
    base = dict(build_from="profile", status="ready", documents=None, source_read_at=None, left_out=None)
    return SimpleNamespace(**{**base, **values})


def test_a_row_speaks_of_its_documents_by_what_the_text_was_made_from():
    chosen, out = [{"id": "1", "name": "a.txt"}], [{"section": "experience", "label": "Typist"}]
    # being made, or such a making failed: the choice of that making
    for state in ("queued", "generating", "failed"):
        fields = site_service.choice_fields(_site(status=state, documents=chosen))
        assert fields["documents"] == chosen and fields["documents_asked"] == chosen
    assert site_service.choice_fields(_site(status="generating", documents=chosen))["step"] == "reading"
    assert site_service.choice_fields(_site(status="queued", documents=chosen))["step"] is None
    done = site_service.choice_fields(_site(status="generating", documents=chosen, source_read_at="t"))
    assert done["step"] is None
    # ready, or its text being published: only when the text really is made from them
    made = site_service.choice_fields(_site(documents=chosen, source_read_at="t", left_out=out))
    assert (made["documents"], made["left_out"]) == (chosen, out)
    for state in ("ready", "queued", "failed"):
        taken_back = site_service.choice_fields(_site(status=state, build_from="content", documents=chosen, left_out=out))
        assert (taken_back["documents"], taken_back["left_out"], taken_back["documents_asked"]) == (None, None, chosen)
    assert site_service.choice_fields(_site())["documents_asked"] is None


def test_taking_the_choice_back_keeps_the_last_choice_asked_for():
    site = _site(documents=[{"id": "1", "name": "a"}], source={"x": 1}, source_read_at="t", left_out=[])
    site_service.forget_source(site)
    assert (site.source, site.source_read_at, site.left_out) == (None, None, None) and site.documents


# --- a position or degree of a site's answer must be the source's entry ---------------------------


def _held(answer, source, company=None):
    kept, _ = only_from_source(answer, source, company, kind="site")
    return kept


SOURCE_2 = {
    "experience": [
        {"company": "Salt Quay Surveys", "title": "Surveyor", "start_date": "2018-03", "end_date": "2021"},
        {"company": "Bluff & Sons Ltd"},
        {"company": "Tern Works", "title": "Rigger"},
    ],
    "education": [
        {"institution": "Lowmoor College", "degree": "BA", "field": "Geography", "end_date": "2012"},
        {"institution": "Dunmere School"},
    ],
}


def test_a_position_stays_only_when_it_is_an_entry_of_the_source():
    answer = {
        "experience": [
            {"company": "Salt Quay Surveys", "title": "Chief Surveyor", "start_date": "2018"},  # reworded, same start
            {"company": "Salt Quay Surveys", "title": "Director", "start_date": "2001", "end_date": "2005"},  # made up
            {"company": "Tern Works", "title": "Cook"},  # the source's title at another place of work
            {"company": "Bluff and Sons", "title": "Anything"},  # no title, no end: company alone is enough here
            {"company": "Nowhere Inc", "title": "Surveyor"},  # the source's title at another company
            {"title": "Rigger"},  # no company: the title alone
            {"company": "Acme", "title": "Surveyor"},  # the posting's company, which the source does not have
        ]
    }
    kept = _held(answer, SOURCE_2, "Acme")["experience"]
    assert [(e.get("company"), e["title"]) for e in kept] == [
        ("Salt Quay Surveys", "Chief Surveyor"),
        ("Bluff and Sons", "Anything"),
        (None, "Rigger"),
    ] or [e["title"] for e in kept] == ["Chief Surveyor", "Anything", "Rigger"]


def test_a_second_position_made_up_at_a_real_employer_is_gone():
    kept = _held({"experience": [{"company": "Salt Quay Surveys", "title": "Principal", "start_date": "2002"}]}, SOURCE_2)
    assert kept["experience"] == []


def test_a_degree_stays_only_when_it_is_an_entry_of_the_source():
    answer = {
        "education": [
            {"institution": "Lowmoor College", "degree": "PhD"},  # a PhD made up at a real school
            {"institution": "Lowmoor College", "degree": "Bachelor", "field": "Geography"},
            {"institution": "Lowmoor College", "degree": "MA", "end_date": "2012"},  # the same year
            {"institution": "Dunmere School", "degree": "Anything"},  # the source says nothing else
            {"institution": "Elsewhere University", "degree": "BA"},  # the degree at another school
            {"degree": "BA Geography"},  # no school: the degree alone
        ]
    }
    kept = _held(answer, SOURCE_2)["education"]
    assert [(e.get("institution"), e["degree"]) for e in kept] == [
        ("Lowmoor College", "Bachelor"),
        ("Lowmoor College", "MA"),
        ("Dunmere School", "Anything"),
        (None, "BA Geography"),
    ]


# --- the profile's free text goes to the scope call only where a chosen text backs it -------------


def _prompt(profile, text):
    return build_messages(profile, [("a.txt", text)])[1]["content"]


def test_a_bullet_no_chosen_text_backs_is_not_sent_but_a_corrected_one_is():
    profile = {
        "experience": [
            {
                "company": "Salt Quay Surveys",
                "title": "Surveyor",
                "description": "Ran the harbour survey programme across nine ports",
                "highlights": [
                    "Cut the survey backlog by forty percent",  # corrected wording of what the document says
                    "Negotiated the secret Osprey layoffs with unions",  # from another document
                    "Ok",  # nothing that says anything
                ],
            }
        ],
        "projects": [
            {
                "name": "Tide Atlas",
                "description": "A printed atlas of every tide table",
                "outcomes": ["Sold 4000 copies", "Won the Osprey medal in 1999"],
                "technologies": ["Python", "Fortran"],
            }
        ],
        "education": [{"institution": "Lowmoor College", "degree": "BA", "notes": "Dissertation on estuary silting"}],
    }
    text = (
        "SALT QUAY SURVEYS. Surveyor. Cut the survey back-\nlog by 40 percent and ran the harbour survey programme "
        "across NINE ports. The Tide Atlas: a printed atlas of every tide table, which sold 4000 copies. Built in PYTHON."
        " Lowmoor College: a dissertation on estuary silting."
    )
    sent = _prompt(profile, text)
    assert "Ran the harbour survey programme" in sent  # upper case, a word broken by a line end
    assert "Cut the survey backlog" in sent
    assert "Osprey" not in sent and '"Ok"' not in sent
    assert "A printed atlas of every tide table" in sent and "Sold 4000 copies" in sent
    assert "Fortran" not in sent and "Python" in sent
    assert "Dissertation on estuary silting" in sent
    # names, titles and dates are never held back
    assert "Salt Quay Surveys" in sent and "Surveyor" in sent and "Tide Atlas" in sent and "Lowmoor College" in sent


def test_accents_and_numbers_count_when_the_words_are_backed():
    profile = {"experience": [{"company": "Café Nord", "title": "Cook", "highlights": ["Served 250 déjeuners every week", "Served 90000 déjeuners in Zürich"]}]}
    sent = _prompt(profile, "Cafe Nord. Served 250 dejeuners every WEEK.")
    assert "Served 250 déjeuners every week" in sent and "90000" not in sent


def test_a_text_with_nothing_that_says_something_is_not_sent():
    profile = {"experience": [{"company": "A Co", "title": "Cook", "description": "Did it", "highlights": ["Led a"]}]}
    sent = _prompt(profile, "Did it. Led a team.")
    assert "Did it" not in sent.split("<profile>")[1] and "Led a" not in sent.split("<profile>")[1]


# --- the pages are copied in an order that never names a missing file -----------------------------


def test_the_public_folder_gets_the_scripts_first_and_the_pages_last(tmp_path, monkeypatch):
    import shutil as shutil_module

    from app.services import public_files

    built, public = tmp_path / "built", tmp_path / "public"
    for name in ("index.html", "404.html", "robots.txt", "_next/static/a.js", "_next/static/b.css", "about/index.html"):
        (built / name).parent.mkdir(parents=True, exist_ok=True)
        (built / name).write_text(name)
    (public / "preview").mkdir(parents=True)
    (public / "preview/index.html").write_text("old")
    (public / "kept.txt").write_text("kept")
    order = []
    real = shutil_module.copyfile
    monkeypatch.setattr(public_files.shutil, "copyfile", lambda a, b: (order.append(Path(a).relative_to(built).as_posix()), real(a, b))[1])
    public_files.publish_pages(built, public)
    names = [n for n in order]
    assert names.index("_next/static/a.js") < names.index("robots.txt") < names.index("index.html")
    assert set(names[-3:]) == {"index.html", "404.html", "about/index.html"}
    assert (public / "_next/static/b.css").read_text() == "_next/static/b.css" and (public / "about/index.html").is_file()
    assert not (public / "preview").exists() and (public / "kept.txt").read_text() == "kept"
    assert not any(p.name.startswith(".") for p in public.rglob("*"))
