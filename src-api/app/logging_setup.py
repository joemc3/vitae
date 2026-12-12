import logging


def configure_app_logging() -> None:
    """Send the app's own log lines (loggers under "app.") to stderr at INFO and up.

    Uvicorn and arq configure only their own loggers, so without this an app line
    reached the container log only through Python's bare last-resort handler, and
    INFO lines not at all. Records still propagate, so pytest's caplog sees them.
    """
    app_logger = logging.getLogger("app")
    if any(getattr(h, "_vitae_app_handler", False) for h in app_logger.handlers):
        return
    handler = logging.StreamHandler()
    handler._vitae_app_handler = True  # type: ignore[attr-defined]
    handler.setFormatter(logging.Formatter("%(asctime)s %(levelname)s %(name)s: %(message)s"))
    app_logger.addHandler(handler)
    app_logger.setLevel(logging.INFO)
