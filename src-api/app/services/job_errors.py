"""What a person is told when a background job fails.

The reason is stored on the row and shown on the page, so it has to be a plain sentence
that says what happened and what to do. Our own messages (a limit, a missing model, the
AI's own error text) are kept. Anything else, the generator's output among it, may hold
paths or markup: the page gets a general sentence and the log gets the detail.
"""

from app.services.llm_service import LLMError
from app.services.word97 import DocReadError


class JobError(Exception):
    """A failure whose message is already written for the person who will read it."""


SITE_FAILED = (
    "The site could not be built because of an unexpected problem. "
    "Press Retry; if it fails again, the server's log has the details."
)
RESUME_FAILED = (
    "The resume could not be made because of an unexpected problem. "
    "Delete it and make it again; if it fails again, the server's log has the details."
)
DOCUMENT_FAILED = (
    "the file could not be read; it may be damaged. "
    "Delete it and upload it again, or save it in another format first."
)


def reason_for(error: BaseException, general: str) -> str:
    if isinstance(error, (JobError, LLMError, DocReadError)):
        return str(error)
    return general
