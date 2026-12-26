from uuid import UUID
from typing import Annotated
from fastapi import APIRouter,Depends,HTTPException
from sqlalchemy.ext.asyncio import AsyncSession
from app.api.deps import ViewScope,resolve_view_scope
from app.db.session import get_db
from app.services import lab, mutation

router=APIRouter(prefix="/lab",tags=["quality"])
DB=Annotated[AsyncSession,Depends(get_db)]
User=Annotated[ViewScope,Depends(resolve_view_scope)]


@router.post("/suggest")
async def suggest(p:lab.Probe,db:DB,scope:User):
    return lab.local_inputs(p)


@router.post("/generate")
async def generate(p:lab.Probe,db:DB,scope:User):
    return await lab.generate(db,scope.user.id,"Propose boundary cases with positional args and expected values or raises per contract. Include valid and invalid inputs.",[p.contract,p.function,p.source],lab.Inputs)


@router.post("/probe")
async def probe(p:lab.Probe,db:DB,scope:User):
    owner=scope.user.id
    await lab.bind(db,owner,p)
    tests=lab.test_source(p)
    result=await lab.suite(owner,p.source,tests)
    return await lab.record(db,owner,p,"probe",dict(**result,tests=tests,cases=[c.model_dump() for c in p.cases],
                       function=p.function,source_hash=lab.digest(p.source),contract=p.contract))

@router.post("/mutation")
async def mutate(p:mutation.Mutation,db:DB,scope:User):
    owner=scope.user.id
    await lab.bind(db,owner,p)
    return await lab.record(db,owner,p,"mutation",await mutation.run(owner,p))
