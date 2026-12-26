"""API errors safe to return to a Lampa client."""


class Issue(Exception):
    status = 400


class Conflict(Issue):
    status = 409


class Unavailable(Issue):
    status = 503


def check(ok, msg='Некорректный запрос'):
    if not ok:
        raise Issue(msg)
