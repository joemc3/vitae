"""What saving one section cleans, checks and keeps (CONTRACT-2 section 1). Pure functions.

Invented data only.
"""
import pytest

from app.services import section_rules as rules
from app.services.section_rules import SectionRefused, compose, prepare, same_section


def refused(section, base, value) -> list[dict]:
    with pytest.raises(SectionRefused) as caught:
        prepare(section, base, value)
    return caught.value.problems


def places(problems) -> list[list]:
    return [p["loc"] for p in problems]


# --- Shape --------------------------------------------------------------------------------


def test_a_wrong_shape_names_the_place_and_a_sentence_and_never_the_text():
    problems = refused("skills", None, [{"category": ["secret text"]}, "also secret"])
    assert places(problems) == [[0, "category"], [1]]
    assert all(isinstance(p["msg"], str) and p["msg"].endswith(".") for p in problems)
    assert "secret" not in str(problems)


def test_a_list_where_basics_is_wanted_is_refused_at_the_top():
    assert places(refused("basics", None, [1])) == [[]]


def test_a_group_name_over_64_characters_is_refused_with_a_sentence():
    [problem] = refused("experience", None, [{"company": "A", "employer_group": "x" * 65}])
    assert problem == {"loc": [0, "employer_group"], "msg": "Use at most 64 characters."}


# --- Cleaning -------------------------------------------------------------------------------


def test_text_is_trimmed_nul_removed_blank_text_and_blank_lines_dropped():
    prepared = prepare(
        "experience",
        [],
        [{"company": "  Acme\x00 Ltd ", "title": "   ", "highlights": ["  one ", "", "  ", "two\x00"], "description": "\n"}],
    )
    assert prepared.cleaned == [{"company": "Acme Ltd", "highlights": ["one", "two"]}]


@pytest.mark.parametrize(
    "typed, stored",
    [
        ("example.com", "https://example.com"),
        ("www.example.com/in/jane", "https://www.example.com/in/jane"),
        ("example.com:8080/x", "https://example.com:8080/x"),
        ("http://example.com", "http://example.com"),
        ("HTTPS://Example.com", "HTTPS://Example.com"),
        ("  example.com  ", "https://example.com"),
    ],
)
def test_web_addresses_are_completed(typed, stored):
    assert prepare("basics", {}, {"website": typed}).cleaned == {"website": stored}
    assert prepare("publications", [], [{"title": "T", "url": typed}]).cleaned[0]["url"] == stored


# --- Needed fields -----------------------------------------------------------------------------

NEEDED = [
    ("experience", {"description": "x"}, [0], "Enter a company or a title."),
    ("education", {"notes": "x"}, [0], "Enter an institution or a degree."),
    ("volunteer", {"description": "x"}, [0], "Enter an organization or a role."),
    ("certifications", {"issuer": "x"}, [0, "name"], "Enter the name of the certification."),
    ("projects", {"role": "x"}, [0, "name"], "Enter the name of the project."),
    ("publications", {"venue": "x"}, [0, "title"], "Enter the title of the publication."),
    ("awards", {"issuer": "x"}, [0, "title"], "Enter the title of the award."),
    ("languages", {"proficiency": "x"}, [0, "language"], "Enter a language."),
    ("skills", {"category": "x"}, [0, "items"], "Enter at least one skill."),
    ("skills", {"category": "x", "items": ["", "  "]}, [0, "items"], "Enter at least one skill."),
]


@pytest.mark.parametrize("section, entry, loc, msg", NEEDED)
def test_what_an_entry_needs(section, entry, loc, msg):
    assert refused(section, [], [entry]) == [{"loc": loc, "msg": msg}]


@pytest.mark.parametrize(
    "section, entry",
    [
        ("experience", {"company": "A"}),
        ("experience", {"title": "T"}),
        ("education", {"institution": "I"}),
        ("education", {"degree": "D"}),
        ("volunteer", {"organization": "O"}),
        ("volunteer", {"role": "R"}),
        ("certifications", {"name": "N"}),
        ("projects", {"name": "N"}),
        ("publications", {"title": "T"}),
        ("awards", {"title": "T"}),
        ("languages", {"language": "L"}),
        ("skills", {"items": ["Go"]}),
    ],
)
def test_the_least_an_entry_can_have_is_accepted(section, entry):
    assert prepare(section, [], [entry]).cleaned == [entry]


def test_an_entry_with_nothing_in_it_is_refused_when_new():
    assert places(refused("experience", [], [{}, {"company": None, "title": "  "}])) == [[0], [1]]


def test_a_name_that_was_there_cannot_be_emptied_but_one_that_was_not_is_fine():
    assert refused("basics", {"name": "Jane"}, {"name": "  ", "title": "T"}) == [
        {"loc": ["name"], "msg": rules.MSG_NAME}
    ]
    assert prepare("basics", {"title": "T"}, {"title": "T2"}).cleaned == {"title": "T2"}


def test_a_stored_name_that_is_blank_is_no_name_so_another_field_can_change():
    assert prepare("basics", {"name": "", "title": "T"}, {"name": "", "title": "T2"}).cleaned["title"] == "T2"
    assert prepare("basics", {"name": "  ", "title": "T"}, {"name": "  ", "title": "T2"}).cleaned["title"] == "T2"


# --- Addresses, email --------------------------------------------------------------------------


@pytest.mark.parametrize(
    "typed",
    [
        "javascript:alert(1)",
        "mailto:jane@example.com",
        "ftp://example.com",
        "two words.com",
        "https://",
        "http://localhost",
        "https://-a.com",
        "tel:5551234",
    ],
)
def test_addresses_that_are_not_web_addresses_are_refused(typed):
    assert refused("basics", {}, {"linkedin": typed}) == [{"loc": ["linkedin"], "msg": rules.MSG_URL}]
    assert places(refused("publications", [], [{"title": "T", "url": typed}])) == [[0, "url"]]


@pytest.mark.parametrize("typed", ["jane@example.com", "a.b+c@mail.example.org"])
def test_an_email_has_the_shape_of_one(typed):
    assert prepare("basics", {}, {"email": typed}).cleaned == {"email": typed}


@pytest.mark.parametrize("typed", ["jane", "jane@", "@example.com", "jane@example", "ja ne@example.com", "a@b@c.com"])
def test_a_text_that_is_not_an_email_is_refused(typed):
    assert refused("basics", {}, {"email": typed}) == [{"loc": ["email"], "msg": rules.MSG_EMAIL}]


# --- Dates ---------------------------------------------------------------------------------------


@pytest.mark.parametrize("date", ["2015", "2015-03", "March 2015", "Mar 2015", "03/2015", "2015-03-12"])
def test_dates_the_app_can_read_are_accepted_everywhere(date):
    for section, field in [("experience", "start_date"), ("education", "start_date"), ("awards", "date")]:
        entry = {"company": "A", "title": "T", "institution": "I", field: date}
        assert prepare(section, [], [entry]).cleaned[0][field] == date


@pytest.mark.parametrize("date", ["Spring 2014", "Expected May 2027", "expected 2027", "Expected Fall 2026"])
def test_seasons_and_expected_are_accepted_outside_work_only(date):
    assert prepare("education", [], [{"institution": "I", "end_date": date}]).cleaned[0]["end_date"] == date
    assert prepare("volunteer", [], [{"role": "R", "start_date": date}]).cleaned
    assert prepare("certifications", [], [{"name": "N", "expiration": date}]).cleaned
    assert refused("experience", [], [{"company": "A", "start_date": date}]) == [
        {"loc": [0, "start_date"], "msg": rules.MSG_DATE}
    ]


@pytest.mark.parametrize(
    "date", ["tomorrow", "13/2015", "2015-13", "1850", "Smarch 2015", "Spring", "Expected soon", "Expected"]
)
def test_a_date_that_cannot_be_read_is_refused(date):
    assert refused("education", [], [{"institution": "I", "start_date": date}]) == [
        {"loc": [0, "start_date"], "msg": rules.MSG_DATE}
    ]


@pytest.mark.parametrize("word", ["Present", "current", "now", "Ongoing", "to date", "Present."])
def test_an_end_may_be_a_word_for_present_but_a_start_may_not(word):
    assert prepare("experience", [], [{"company": "A", "start_date": "2015", "end_date": word}]).cleaned
    assert places(refused("experience", [], [{"company": "A", "start_date": word}])) == [[0, "start_date"]]


def test_the_end_is_not_before_the_start_compared_only_as_exactly_as_both_are_given():
    ok = [("2015", "2015-03"), ("2015-03", "2015"), ("2015-03", "2015-03"), ("2015", "2016"), ("March 2015", "2015-04")]
    for start, end in ok:
        assert prepare("experience", [], [{"company": "A", "start_date": start, "end_date": end}]).cleaned, (start, end)
    for start, end in [("2016", "2015"), ("2015-04", "2015-03"), ("2016", "2015-03")]:
        problems = refused("experience", [], [{"company": "A", "start_date": start, "end_date": end}])
        assert problems == [{"loc": [0, "end_date"], "msg": rules.MSG_ORDER}], (start, end)


# --- Odd values that were already stored are never refused -----------------------------------


def test_a_value_the_stored_section_has_in_the_same_field_is_never_refused():
    odd = {"company": "Acme", "start_date": "sometime in the 90s", "end_date": "2001", "highlights": ["a"]}
    # a highlight is added to the entry with the odd date; the odd date goes back as it was
    edited = {**odd, "highlights": ["a", "b"]}
    assert prepare("experience", [odd], [edited]).cleaned == [edited]
    # the same odd date on another entry is also the stored one
    assert prepare("experience", [odd], [odd, {"company": "B", "start_date": "sometime in the 90s"}]).cleaned
    # a different odd date is not
    assert places(refused("experience", [odd], [{**edited, "start_date": "in the 80s"}])) == [[0, "start_date"]]


def test_the_same_pair_of_dates_in_the_stored_section_is_not_checked_for_order():
    backwards = {"company": "Acme", "start_date": "2020", "end_date": "2010"}
    assert prepare("experience", [backwards], [{**backwards, "title": "Lead"}]).cleaned
    assert places(refused("experience", [backwards], [{**backwards, "end_date": "2011"}])) == [[0, "end_date"]]


def test_an_odd_basics_field_is_never_refused_when_it_was_stored():
    base = {"name": "Jane", "email": "not an email", "website": "javascript:x"}
    assert prepare("basics", base, {**base, "title": "New"}).cleaned == {**base, "title": "New"}


def test_stored_entries_that_would_not_pass_do_not_stop_a_save_beside_them():
    empty, no_need = {}, {"description": "text only"}
    prepared = prepare("experience", [empty, no_need], [empty, no_need, {"company": "New"}])
    assert prepared.unchanged == [True, True, False]


# --- All problems at once ----------------------------------------------------------------------------


def test_every_problem_comes_in_one_answer():
    problems = refused(
        "experience",
        [],
        [
            {"description": "no company or title"},
            {"company": "A", "start_date": "someday", "end_date": "2010-01"},
            {"company": "B", "start_date": "2020", "end_date": "2010"},
        ],
    )
    assert places(problems) == [[0], [1, "start_date"], [2, "end_date"]]
    basics = refused("basics", {"name": "J"}, {"email": "x", "linkedin": "a b", "website": "ftp://x.com"})
    assert sorted(places(basics)) == [["email"], ["linkedin"], ["name"], ["website"]]


# --- What is stored: unchanged entries, unknown fields ---------------------------------------------


def test_comparison_treats_missing_null_blank_and_empty_as_equal_but_an_empty_entry_is_an_entry():
    assert same_section("projects", [{"name": "A", "role": None, "technologies": []}], [{"name": "A", "role": " "}])
    assert not same_section("projects", [], [{}])
    assert same_section("projects", [{}], [{"name": None}])
    assert same_section("basics", {"name": "J", "unknown": 1}, {"name": "J"})  # only known fields count
    assert not same_section("projects", [{"name": "A"}, {"name": "B"}], [{"name": "B"}, {"name": "A"}])  # order counts


def test_unchanged_entries_are_stored_verbatim_with_the_fields_the_app_does_not_know():
    stored = [{"name": "A", "future": {"x": 1}, "technologies": ["Go", ""]}, {"name": "B", "location": "Here"}]
    prepared = prepare("projects", stored, [stored[1], stored[0], {"name": "C"}])
    assert compose(prepared, stored) == [stored[1], stored[0], {"name": "C"}]


def test_a_changed_entry_keeps_unknown_fields_only_when_the_list_keeps_its_length():
    stored = [{"name": "A", "future": 1}, {"name": "B", "future": 2}]
    same_length = prepare("projects", stored, [stored[0], {"name": "B2"}])
    assert compose(same_length, stored) == [stored[0], {"name": "B2", "future": 2}]
    longer = prepare("projects", stored, [stored[0], {"name": "B2"}, {"name": "C"}])
    assert compose(longer, stored) == [stored[0], {"name": "B2"}, {"name": "C"}]
    removed = prepare("projects", stored, [{"name": "B2"}])
    assert compose(removed, stored) == [{"name": "B2"}]


def test_an_entry_that_moved_does_not_pass_its_unknown_fields_to_the_one_now_at_its_place():
    stored = [{"name": "A", "future": 1}, {"name": "B", "future": 2}]
    # B moved to the front, and a new entry stands where B was: B is still in the list, so
    # its unknown fields stay with B and the new entry has none.
    prepared = prepare("projects", stored, [stored[1], {"name": "New"}])
    assert compose(prepared, stored) == [stored[1], {"name": "New"}]


def test_basics_always_keeps_unknown_fields_and_an_unchanged_basics_is_what_is_stored():
    stored = {"name": "Jane", "pronouns": "x"}
    assert compose(prepare("basics", stored, {"name": "Jane", "title": "T"}), stored) == {
        "name": "Jane", "title": "T", "pronouns": "x",
    }
    assert compose(prepare("basics", stored, {"name": "Jane"}), stored) == stored


def test_grouping_by_hand_is_not_a_change_so_the_entry_stays_as_stored():
    stored = [{"description": "no company or title", "future": 1}, {"company": "B", "title": "T"}]
    value = [{**stored[0], "employer_group": "g"}, {**stored[1], "employer_group": "g"}]
    prepared = prepare("experience", stored, value)
    assert prepared.unchanged == [True, True]
    grouped = compose(prepared, stored)
    assert grouped == [{**stored[0], "employer_group": "g"}, {**stored[1], "employer_group": "g"}]
    # and taken away again
    back = prepare("experience", grouped, stored)
    assert compose(back, grouped) == stored


def test_a_group_name_is_cleaned_and_a_blank_one_removes_the_grouping():
    stored = [{"company": "A", "employer_group": "g"}]
    padded = prepare("experience", stored, [{"company": "A", "employer_group": " g "}])
    assert compose(padded, stored) == stored
    blank = prepare("experience", stored, [{"company": "A", "employer_group": "  "}])
    assert compose(blank, stored) == [{"company": "A"}]


def test_removing_an_entry_with_nothing_in_it_is_a_change():
    stored = [{"name": "A"}, {}]
    prepared = prepare("projects", stored, [{"name": "A"}])
    result = compose(prepared, stored)
    assert result == [{"name": "A"}] and not same_section("projects", stored, result)


# --- Review fixes: a field nobody changed stays as it was --------------------------------------


def test_basics_fields_nobody_changed_are_not_cleaned_or_completed():
    base = {"name": " Jane ", "title": "Engineer", "linkedin": "janedoe", "email": " jane@example.com "}
    prepared = prepare("basics", base, {**base, "title": " Lead "})
    assert prepared.cleaned == {**base, "title": "Lead"}
    assert compose(prepared, base) == {**base, "title": "Lead"}
    # a blank that stays blank needs no care
    assert prepare("basics", {"name": "J", "title": " "}, {"name": "J", "title": " ", "website": "x.org"}).cleaned == {
        "name": "J",
        "website": "https://x.org",
    }


def test_a_changed_entry_keeps_the_fields_nobody_changed_and_a_new_entry_is_cleaned_whole():
    stored = [{"title": "Small queues", "url": "10.1000/xyz", "venue": " Journal "}]
    value = [{**stored[0], "title": " Smaller queues "}, {"title": "New", "url": "example.org/a"}]
    # one entry replaced in a list of the same length: it has a counterpart
    prepared = prepare("publications", stored, [{**stored[0], "title": " Smaller queues "}])
    assert prepared.cleaned == [{"title": "Smaller queues", "url": "10.1000/xyz", "venue": " Journal "}]
    longer = prepare("publications", stored, value)
    assert longer.cleaned[1] == {"title": "New", "url": "https://example.org/a"}


def test_the_uncompleted_stored_form_is_never_refused_and_sending_twice_gives_the_same_result():
    base = {"name": "J", "website": "janedoe", "linkedin": "in/jane"}
    value = {**base, "title": "T"}
    first = compose(prepare("basics", base, value), base)
    again = compose(prepare("basics", base, value), first)
    assert first == again == {**base, "title": "T"}


# --- Dates and words ----------------------------------------------------------------------------


@pytest.mark.parametrize(
    "date, parsed",
    [
        ("15 March 2015", (2015, 3)),
        ("15. March 2015", (2015, 3)),
        ("1 Sept 2015", (2015, 9)),
        ("Mar-2015", (2015, 3)),
        ("march-2015", (2015, 3)),
        ("March 15, 2015", (2015, 3)),
        ("March 2015", (2015, 3)),
    ],
)
def test_a_day_before_the_month_and_a_hyphen_after_it_are_read(date, parsed):
    from app.services.employers import parse_date

    assert parse_date(date) == parsed


@pytest.mark.parametrize("date", ["03/15/2015", "15.03.2015", "03/04/2015", "15 Smarch 2015", "99 2015"])
def test_dates_in_numbers_with_a_day_and_the_year_last_stay_refused(date):
    from app.services.employers import parse_date

    assert parse_date(date) is None


@pytest.mark.parametrize(
    "word", ["Never", "none", "No expiration", "NO EXPIRY", "Does not expire", "N/A", "n/a.", "Never."]
)
def test_a_certification_may_say_it_does_not_expire_but_the_date_obtained_may_not(word):
    assert prepare("certifications", [], [{"name": "N", "expiration": word}]).cleaned
    assert places(refused("certifications", [], [{"name": "N", "date_obtained": word}])) == [[0, "date_obtained"]]


@pytest.mark.parametrize(
    "word", ["Forthcoming", "in press", "In preparation", "Submitted", "ACCEPTED.", "Under review"]
)
def test_a_publication_may_say_it_is_not_out_yet(word):
    assert prepare("publications", [], [{"title": "T", "date": word}]).cleaned
    assert places(refused("awards", [], [{"title": "T", "date": word}])) == [[0, "date"]]


# --- Addresses -----------------------------------------------------------------------------------


@pytest.mark.parametrize(
    "typed",
    [
        "https://jane@example.com",
        "jane@example.com",
        "https://user:pw@example.com/x",
        "10.1000/xyz123",
        "https://10.1000/xyz123",
        "https://example.123",
        "http://256.1.1.1",
        "http://1.2.3",
    ],
)
def test_an_email_a_doi_and_a_number_host_are_not_web_addresses(typed):
    assert refused("basics", {}, {"website": typed}) == [{"loc": ["website"], "msg": rules.MSG_URL}]


@pytest.mark.parametrize(
    "typed",
    [
        "example.com/@jane",
        "https://medium.com/@jane",
        "http://192.168.1.1",
        "http://255.255.255.255/x",
        "my_host.example.com",
        "https://a_b.c_d.example.org/x",
        "https://\u092e\u0947\u0930\u093e.\u092d\u093e\u0930\u0924",
        "https://example.com/a@b",
    ],
)
def test_ordinary_addresses_are_accepted(typed):
    assert prepare("basics", {}, {"website": typed}).cleaned


def test_an_underscore_in_the_last_two_labels_is_refused():
    assert places(refused("basics", {}, {"website": "https://example.c_m"})) == [["website"]]
    assert places(refused("basics", {}, {"website": "https://my_site.com"})) == [["website"]]


# --- Twins, long email, half an emoji -----------------------------------------------------------


def test_of_two_equal_entries_an_unchanged_one_takes_the_stored_entry_at_its_own_place():
    stored = [{"name": "Same", "future": 1}, {"name": "Same", "future": 2}]
    # the first is edited, the second stays: it is the second stored one, not the first match
    assert compose(prepare("projects", stored, [{"name": "Other"}, stored[1]]), stored)[1] == stored[1]
    assert compose(prepare("projects", stored, [stored[0], {"name": "Other"}]), stored)[0] == stored[0]
    # unchanged entries in the same order, and one added
    assert compose(prepare("projects", stored, [stored[0], stored[1], {"name": "C"}]), stored)[:2] == stored


def test_an_email_over_254_characters_is_refused_before_any_pattern_runs():
    long_local = "a" * 250 + "@example.com"
    assert refused("basics", {}, {"email": long_local}) == [{"loc": ["email"], "msg": rules.MSG_EMAIL}]
    assert prepare("basics", {}, {"email": "a" * 64 + "@" + "b" * 60 + ".com"}).cleaned
    import time

    started = time.perf_counter()
    refused("basics", {}, {"email": "a@" + "." * 40_000})
    assert time.perf_counter() - started < 0.5


def test_half_an_emoji_is_dropped_like_a_nul():
    assert prepare("projects", [], [{"name": "Tide\ud83d pool", "outcomes": ["a\ude00b"]}]).cleaned == [
        {"name": "Tide pool", "outcomes": ["ab"]}
    ]


def test_half_an_emoji_in_what_is_kept_is_refused_not_a_500():
    base = {"name": "J", "title": "Eng\ud83d"}
    assert refused("basics", base, {**base, "website": "x.org"}) == [{"loc": ["title"], "msg": rules.MSG_CHARACTER}]
    entry = {"name": "A\ud83d"}
    assert refused("projects", [entry], [entry, {"name": "B"}]) == [{"loc": [0], "msg": rules.MSG_CHARACTER}]
