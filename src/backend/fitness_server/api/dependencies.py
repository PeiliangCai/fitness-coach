from typing import Annotated

from fastapi import Depends, Request

from ..storage.database import Database


def get_db(request: Request) -> Database:
    return request.app.state.database


Db = Annotated[Database, Depends(get_db)]
