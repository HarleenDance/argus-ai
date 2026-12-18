"""Short-lived DB relay from a Compose backend to a dedicated Docker runner."""

import asyncio
from dataclasses import asdict
from datetime import timedelta
from uuid import uuid4

from sqlalchemy import delete, func, select, update

from app.core.config import settings
from app.db.base import utcnow
from app.models import SandboxRequest as Job
from app.services import python_runner


async def enqueue(factory, source, timeout):
    jid = uuid4()
    window = min(int(timeout), 12) + 6
    deadline = asyncio.get_running_loop().time() + window
    async with factory() as db:
        await db.execute(delete(Job).where(Job.expires_at < utcnow()))
        pending = await db.scalar(select(func.count()).select_from(Job))
        if pending >= settings.SANDBOX_PARALLEL * 3:
            return python_runner.Execution(-1, "隔离运行队列已满", blocked=True)
        db.add(Job(id=jid, status="queued", source=source, timeout=int(timeout),
                   expires_at=utcnow() + timedelta(seconds=window)))
        await db.commit()
    try:
        while asyncio.get_running_loop().time() < deadline:
            await asyncio.sleep(0.25)
            async with factory() as db:
                record = await db.get(Job, jid)
                if not record:
                    break
                if record.status == "done" and record.result:
                    return python_runner.Execution(**record.result)
        return python_runner.Execution(-1, "隔离节点未及时返回，请检查节点状态", timed_out=True, blocked=True)
    finally:
        async with factory() as db:
            await db.execute(delete(Job).where(Job.id == jid))
            await db.commit()


async def run_one(factory):
    if python_runner.mode() != "docker":
        raise RuntimeError("The dedicated worker requires SANDBOX_MODE=docker")
    async with factory() as db:
        job = await db.scalar(select(Job).where(Job.status == "queued", Job.expires_at > utcnow())
                              .order_by(Job.created_at).limit(1).with_for_update(skip_locked=True))
        if not job:
            return False
        jid, source, timeout = job.id, job.source, job.timeout
        claimed = await db.execute(update(Job).where(Job.id == jid, Job.status == "queued")
                                   .values(status="running", source=""))
        await db.commit()
        if not claimed.rowcount:
            return False
    if not 1 <= timeout <= 12 or len(source) > 260000 or job.expires_at <= utcnow():
        result = python_runner.Execution(-1, "运行参数无效或已过期", blocked=True)
    else:
        result = await python_runner.execute(source, timeout)
    async with factory() as db:
        await db.execute(update(Job).where(Job.id == jid, Job.status == "running")
                         .values(status="done", result=asdict(result)))
        await db.commit()
    return True


async def serve(factory):
    async def lane():
        while True:
            if not await run_one(factory):
                await asyncio.sleep(0.35)

    async def cleanup():
        while True:
            async with factory() as db:
                await db.execute(delete(Job).where(Job.expires_at < utcnow()))
                await db.commit()
            await asyncio.sleep(30)

    await asyncio.gather(cleanup(), *(lane() for _ in range(settings.SANDBOX_PARALLEL)))


if __name__ == "__main__":
    from app.db.session import async_session_factory

    asyncio.run(serve(async_session_factory))
