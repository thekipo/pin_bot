import asyncio
import contextlib
import logging

import uvicorn

from app.bot import run_bot
from app.config import settings

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")


async def run_api() -> None:
    config = uvicorn.Config("app.main:app", host=settings.host, port=settings.port, reload=False, log_level="info")
    server = uvicorn.Server(config)
    await server.serve()


async def main() -> None:
    api_task = asyncio.create_task(run_api(), name="api")
    bot_task = asyncio.create_task(run_bot(), name="bot")
    try:
        done, pending = await asyncio.wait({api_task, bot_task}, return_when=asyncio.FIRST_COMPLETED)
        for task in pending:
            task.cancel()
        await asyncio.gather(*pending, return_exceptions=True)

        for task in done:
            exc = task.exception()
            if exc and not isinstance(exc, asyncio.CancelledError):
                raise exc
    except asyncio.CancelledError:
        for task in (api_task, bot_task):
            task.cancel()
        await asyncio.gather(api_task, bot_task, return_exceptions=True)


if __name__ == "__main__":
    with contextlib.suppress(KeyboardInterrupt):
        asyncio.run(main())
