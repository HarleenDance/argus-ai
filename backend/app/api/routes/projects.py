"""Explicit membership and revocable project sharing, independent of platform view mode."""

from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, ConfigDict, Field, field_validator
from sqlalchemy import delete, func, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_user
from app.db.base import utcnow
from app.db.session import get_db
from app.models import ProjectMember, ProjectNote, ProjectRequirement, Requirement, TeamProject, User
from app.models import Department, DepartmentUser, CIWatch, ProjectArchive, ProjectAudit, ProjectJob, NoteRevision
from app.services import team_ci
from app.schemas.validators import reject_null_bytes
from app.services.notification_service import add_notification
from app.services.project_service import meeting_advice, project_snapshot

router = APIRouter(prefix="/projects", tags=["projects"])


class ProjectInput(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    @field_validator("*")
    @classmethod
    def clean(cls, value):
        return reject_null_bytes(value) if isinstance(value, str) else value


class CreateProject(ProjectInput):
    name: str = Field(min_length=1, max_length=80)
    summary: str = Field(default="", max_length=500)


class SetRole(ProjectInput):
    role: Literal["viewer", "editor"]


class AddMember(SetRole):
    username: str = Field(min_length=1, max_length=64)


class PublishNote(ProjectInput):
    kind: Literal["standard", "decision"]
    title: str = Field(min_length=1, max_length=100)
    body: str = Field(min_length=1, max_length=4000)


def audit(db, pid, user, action, subject=""):
    db.add(ProjectAudit(project_id=pid, actor_id=user.id, action=action, subject=str(subject)[:240]))


async def _access(db, pid, user, permission="read", *, write=False, allow_archived=False):
    if write:
        # Serialize changes before checking roles, including on SQLite which ignores FOR UPDATE.
        await db.execute(update(TeamProject).where(TeamProject.id == pid).values(updated_at=utcnow()))
    row = (await db.execute(
        select(TeamProject, ProjectMember.role).join(ProjectMember)
        .where(TeamProject.id == pid, ProjectMember.user_id == user.id)
        .execution_options(populate_existing=True)
    )).one_or_none()
    if not row:
        raise HTTPException(404, "项目不存在或你已不在项目中")
    project, membership = row
    role = "owner" if project.owner_id == user.id else membership
    if permission == "owner" and role != "owner":
        raise HTTPException(403, "仅项目负责人可执行该操作")
    if permission == "edit" and role == "viewer":
        raise HTTPException(403, "只读成员无法发布内容")
    if not allow_archived and (write or permission != "read") and await db.get(ProjectArchive, pid):
        raise HTTPException(409, "该项目已归档，请先恢复项目")
    return project, role


async def _roster(db, pid, owner_id, user_id):
    rows = await db.execute(
        select(User.id, User.username, User.is_active, ProjectMember.role, Department.path)
        .join(ProjectMember, ProjectMember.user_id == User.id)
        .outerjoin(DepartmentUser, DepartmentUser.user_id == User.id)
        .outerjoin(Department, Department.id == DepartmentUser.department_id)
        .where(ProjectMember.project_id == pid).order_by(ProjectMember.created_at)
    )
    return [dict(id=r.id, username=r.username, department=r.path, active=r.is_active, me=r.id == user_id,
                 role="owner" if r.id == owner_id else r.role) for r in rows]


async def _commit(db):
    try:
        await db.commit()
    except IntegrityError as exc:
        await db.rollback()
        raise HTTPException(409, "记录已存在或关联已变更，请刷新后重试") from exc
    return {"ok": True}


def _notify(db, uid, title):
    add_notification(db, owner_id=uid, type="info", source="project", title=title,
                     body="请到「项目空间」查看当前有权访问的内容。")


@router.get("")
async def projects(user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    p, m, s = TeamProject, ProjectMember, ProjectRequirement
    member_count = select(func.count()).select_from(m).where(m.project_id == p.id).scalar_subquery()
    shared_count = select(func.count()).select_from(s).where(s.project_id == p.id).scalar_subquery()
    rows = await db.execute(
        select(p, m.role, member_count.correlate(p), shared_count.correlate(p), ProjectArchive.created_at)
        .join(m, m.project_id == p.id).outerjoin(ProjectArchive, ProjectArchive.project_id == p.id)
        .where(m.user_id == user.id).order_by(p.updated_at.desc(), p.id)
    )
    return [dict(id=project.id, name=project.name, summary=project.summary, members=count, shared=shared, archived=archived,
                 role="owner" if project.owner_id == user.id else role)
            for project, role, count, shared, archived in rows]


@router.post("", status_code=201)
async def create(data: CreateProject, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    project = TeamProject(name=data.name, summary=data.summary, owner_id=user.id)
    db.add(project)
    await db.flush()
    db.add(ProjectMember(project_id=project.id, user_id=user.id, role="editor"))
    audit(db, project.id, user, "project.create", project.name)
    await _commit(db)
    return {"id": project.id}


@router.get("/shared/{rid}")
async def shared_with(rid: UUID, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    """Let the author check the current audience before editing a shared requirement."""
    p, m, s = TeamProject, ProjectMember, ProjectRequirement
    rows = await db.execute(
        select(p.id, p.name, func.count(m.user_id).label("members"))
        .join(s, s.project_id == p.id).join(m, m.project_id == p.id)
        .join(Requirement, Requirement.id == s.requirement_id)
        .where(s.requirement_id == rid, s.shared_by == user.id, Requirement.owner_id == user.id)
        .group_by(p.id, p.name).order_by(p.name, p.id)
    )
    return [dict(id=row.id, name=row.name, members=row.members) for row in rows]


@router.get("/{pid}")
async def overview(pid: UUID, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    project, role = await _access(db, pid, user)
    roster = await _roster(db, pid, project.owner_id, user.id)
    names = {m["id"]: m["username"] for m in roster}
    snapshot = await project_snapshot(db, pid, user.id, names)
    notes = (await db.scalars(select(ProjectNote).where(ProjectNote.project_id == pid)
                              .order_by(ProjectNote.created_at.desc()))).all()
    archived = await db.get(ProjectArchive, pid)
    ci = await team_ci.project_ci(db, pid)
    versions = dict((await db.execute(
        select(NoteRevision.note_id, func.max(NoteRevision.version)).join(ProjectNote)
        .where(ProjectNote.project_id == pid).group_by(NoteRevision.note_id)
    )).all())
    # A second check prevents serving a snapshot if membership changed mid-read.
    _, role = await _access(db, pid, user)
    return dict(id=pid, name=project.name, summary=project.summary, role=role, members=roster, **snapshot,
                archived=archived.created_at if archived else None, ci=ci,
                channels=[k for k in ("feishu", "dingtalk", "wecom") if role == "owner" and team_ci.connection(pid).get(k)],
                notes=[dict(id=n.id, title=n.title, body=n.body, kind=n.kind, created_at=n.created_at,
                            version=versions.get(n.id, 0) + 1,
                            author=names.get(n.author_id, "原项目成员"), own=n.author_id == user.id) for n in notes])


@router.post("/{pid}/advice")
async def advice(pid: UUID, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    await _access(db, pid, user, "owner")
    snapshot = await project_snapshot(db, pid, user.id, {})
    result = await meeting_advice(db, user.id, snapshot)
    await _access(db, pid, user, "owner")
    return {**result, "as_of": snapshot["as_of"]}


@router.post("/{pid}/members", status_code=201)
async def add_member(pid: UUID, data: AddMember, user: User = Depends(get_current_user),
                     db: AsyncSession = Depends(get_db)):
    await _access(db, pid, user, "owner", write=True)
    member = await db.scalar(select(User).where(User.username == data.username, User.is_active.is_(True)))
    if not member:
        raise HTTPException(404, "未找到该有效账号，请核对用户名")
    if await db.get(ProjectMember, (pid, member.id)):
        raise HTTPException(409, "该账号已在项目中")
    db.add(ProjectMember(project_id=pid, user_id=member.id, role=data.role))
    audit(db, pid, user, "member.add", f"{member.username} → {data.role}")
    _notify(db, member.id, "你已加入新项目")
    return await _commit(db)


async def _target(db, project, uid):
    member = await db.get(ProjectMember, (project.id, uid))
    if not member:
        raise HTTPException(404, "成员不存在")
    if uid == project.owner_id:
        raise HTTPException(409, "请先将负责人移交给其他协作者")
    return member


@router.patch("/{pid}/members/{uid}")
async def set_role(pid: UUID, uid: UUID, data: SetRole, user: User = Depends(get_current_user),
                   db: AsyncSession = Depends(get_db)):
    project, _ = await _access(db, pid, user, "owner", write=True)
    target = await _target(db, project, uid)
    if data.role == "viewer":
        await _detach(db, pid, uid)
        await db.execute(delete(ProjectRequirement).where(ProjectRequirement.project_id == pid,
                                                        ProjectRequirement.shared_by == uid))
    audit(db, pid, user, "member.role", f"{(await db.get(User, uid)).username} {target.role} → {data.role}")
    target.role = data.role
    _notify(db, uid, "你的项目权限已变更")
    return await _commit(db)


@router.post("/{pid}/transfer/{uid}")
async def transfer(pid: UUID, uid: UUID, user: User = Depends(get_current_user),
                   db: AsyncSession = Depends(get_db)):
    project, _ = await _access(db, pid, user, "owner", write=True)
    target = await _target(db, project, uid)
    if target.role != "editor" or not await db.scalar(select(User.is_active).where(User.id == uid)):
        raise HTTPException(409, "仅能移交给有效的协作者")
    audit(db, pid, user, "project.transfer", (await db.get(User, uid)).username)
    project.owner_id = uid
    _notify(db, uid, "你已成为项目负责人")
    return await _commit(db)


@router.delete("/{pid}/members/{uid}")
async def remove_member(pid: UUID, uid: UUID, user: User = Depends(get_current_user),
                        db: AsyncSession = Depends(get_db)):
    project, role = await _access(db, pid, user, write=True, allow_archived=True)
    if role != "owner" and uid != user.id:
        raise HTTPException(403, "只能自行退出项目")
    target = await _target(db, project, uid)
    await _detach(db, pid, uid)
    audit(db, pid, user, "member.remove", (await db.get(User, uid)).username)
    await db.delete(target)  # Composite FK also revokes this author's shares.
    _notify(db, uid if uid != user.id else project.owner_id, "项目成员已退出")
    return await _commit(db)


@router.post("/{pid}/requirements/{rid}", status_code=201)
async def share(pid: UUID, rid: UUID, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    project, _ = await _access(db, pid, user, "edit", write=True)
    if not await db.scalar(select(Requirement.id).where(Requirement.id == rid, Requirement.owner_id == user.id)):
        raise HTTPException(404, "请先选择本人创建的需求")
    db.add(ProjectRequirement(project_id=pid, requirement_id=rid, shared_by=user.id))
    audit(db, pid, user, "requirement.share", rid)
    if project.owner_id != user.id:
        _notify(db, project.owner_id, "项目有新共享需求")
    return await _commit(db)


@router.delete("/{pid}/requirements/{rid}")
async def withdraw(pid: UUID, rid: UUID, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    _, role = await _access(db, pid, user, write=True, allow_archived=True)
    link = await db.get(ProjectRequirement, (pid, rid))
    if not link:
        raise HTTPException(404, "该需求已不在项目中")
    if role != "owner" and link.shared_by != user.id:
        raise HTTPException(403, "仅发布人或负责人可撤下")
    await _detach(db, pid, link.shared_by, rid)
    audit(db, pid, user, "requirement.withdraw", rid)
    await db.delete(link)
    return await _commit(db)


@router.post("/{pid}/notes", status_code=201)
async def publish(pid: UUID, data: PublishNote, user: User = Depends(get_current_user),
                  db: AsyncSession = Depends(get_db)):
    await _access(db, pid, user, "edit", write=True)
    db.add(ProjectNote(project_id=pid, author_id=user.id, **data.model_dump()))
    audit(db, pid, user, "note.publish", data.kind)
    return await _commit(db)


@router.delete("/{pid}/notes/{nid}")
async def delete_note(pid: UUID, nid: UUID, user: User = Depends(get_current_user),
                      db: AsyncSession = Depends(get_db)):
    _, role = await _access(db, pid, user, "edit", write=True)
    note = await db.get(ProjectNote, nid)
    if not note or note.project_id != pid:
        raise HTTPException(404, "记录不存在")
    if role != "owner" and note.author_id != user.id:
        raise HTTPException(403, "仅发布人或负责人可删除")
    audit(db, pid, user, "note.delete", nid)
    await db.delete(note)
    return await _commit(db)


async def _detach(db, pid, uid, rid=None):
    stmt = (select(CIWatch.requirement_id).join(ProjectRequirement)
            .where(CIWatch.project_id == pid, ProjectRequirement.shared_by == uid))
    if rid:
        stmt = stmt.where(CIWatch.requirement_id == rid)
    ids = list(await db.scalars(stmt))
    await team_ci.invalidate(db, ids)
    for item in ids:
        db.add(ProjectAudit(project_id=pid, action="ci.detached", subject=str(item)))


@router.put("/{pid}/watch/{rid}")
async def watch(pid: UUID, rid: UUID, enabled: bool, user: User = Depends(get_current_user),
                db: AsyncSession = Depends(get_db)):
    await _access(db, pid, user, "edit", write=True)
    link = await db.get(ProjectRequirement, (pid, rid))
    if not link or link.shared_by != user.id:
        raise HTTPException(403, "只有共享该需求的作者可以变更 CI 绑定")
    current = await db.scalar(select(CIWatch).where(CIWatch.requirement_id == rid))
    if current and current.project_id != pid:
        raise HTTPException(409, "该需求已在其他项目中绑定 CI")
    if enabled:
        source = team_ci.source(pid)
        if not source:
            raise HTTPException(409, "请管理员先配置本项目的 GitHub 工作流")
        if not current:
            db.add(CIWatch(project_id=pid, requirement_id=rid, source=source))
        elif current.source != source:
            current.source = source
        else:
            return {"ok": True}
    elif current:
        await db.delete(current)
    else:
        return {"ok": True}
    await team_ci.invalidate(db, [rid])
    audit(db, pid, user, "ci.enable" if enabled else "ci.disable", rid)
    return await _commit(db)


@router.put("/{pid}/archive")
async def archive(pid: UUID, enabled: bool, user: User = Depends(get_current_user),
                  db: AsyncSession = Depends(get_db)):
    await _access(db, pid, user, "owner", write=True, allow_archived=True)
    existing = await db.get(ProjectArchive, pid)
    if enabled and not existing:
        db.add(ProjectArchive(project_id=pid))
        await db.execute(update(ProjectJob).where(ProjectJob.project_id == pid,
                                                 ProjectJob.status.in_(("queued", "running")))
                         .values(status="paused", lease=None))
    elif not enabled and existing:
        await db.delete(existing)
    else:
        return {"ok": True}
    audit(db, pid, user, "project.archive" if enabled else "project.restore")
    return await _commit(db)


async def audit_page(db, pid, before):
    stmt = (select(ProjectAudit, User.username).outerjoin(User)
            .where(ProjectAudit.project_id == pid).order_by(ProjectAudit.id.desc()).limit(51))
    if before:
        stmt = stmt.where(ProjectAudit.id < before)
    rows = (await db.execute(stmt)).all()
    return dict(items=[dict(id=a.id, actor=name or "系统", action=a.action, subject=a.subject, at=a.created_at)
                       for a, name in rows[:50]], more=len(rows) > 50)


@router.get("/{pid}/audit")
async def project_history(pid: UUID, before: int = 0, user: User = Depends(get_current_user),
                          db: AsyncSession = Depends(get_db)):
    await _access(db, pid, user, "owner", allow_archived=True)
    return await audit_page(db, pid, before)


class Revision(PublishNote):
    version: int = Field(ge=1)


@router.put("/{pid}/notes/{nid}")
async def revise(pid: UUID, nid: UUID, data: Revision, user: User = Depends(get_current_user),
                 db: AsyncSession = Depends(get_db)):
    await _access(db, pid, user, "edit", write=True)
    note = await db.get(ProjectNote, nid)
    if not note or note.project_id != pid or note.author_id != user.id:
        raise HTTPException(404, "仅作者可修订自己的记录")
    latest = await db.scalar(select(func.max(NoteRevision.version)).where(NoteRevision.note_id == nid))
    if data.version != (latest or 0) + 1:
        raise HTTPException(409, "记录版本已更新，请刷新后重新编辑")
    db.add(NoteRevision(note_id=nid, version=data.version, title=note.title, kind=note.kind, body=note.body))
    note.title, note.kind, note.body = data.title, data.kind, data.body
    audit(db, pid, user, "note.revise", f"{nid} v{data.version + 1}")
    return await _commit(db)


@router.get("/{pid}/notes/{nid}/history")
async def history(pid: UUID, nid: UUID, user: User = Depends(get_current_user),
                  db: AsyncSession = Depends(get_db)):
    await _access(db, pid, user)
    rows = await db.scalars(select(NoteRevision).join(ProjectNote).where(
        ProjectNote.project_id == pid, NoteRevision.note_id == nid).order_by(NoteRevision.version.desc()))
    return [dict(title=r.title, body=r.body, kind=r.kind, version=r.version, superseded_at=r.created_at)
            for r in rows]
