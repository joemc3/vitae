from typing import Any

from pydantic import BaseModel


class OutputRefineRequest(BaseModel):
    """A message in the conversation beside a resume.

    `content`, `turns` and `before` are read by hand (`output_refiner`): whatever is odd in them
    is a sentence or is left out, never a 500.
    """

    provider: str
    message: str = ""
    content: Any = None
    turns: Any = None
    before: Any = None
