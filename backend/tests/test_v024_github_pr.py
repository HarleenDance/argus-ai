"""v0.24.0 GitHub proactive PR: branch/commit/PR REST calls and pipeline write-back."""

from __future__ import annotations

import base64
from collections.abc import AsyncGenerator
from uuid import UUID

import httpx
import pytest
import pytest_asyncio
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.requirement import Requirement, RequirementTask
from app.models.review import Review
from app.models.user import User
from app.services import github_service
from app.services.review_runner import drain_review_tasks
from tests.conftest import auth_headers, register_user

_TEST_CODE = (
    "from impl import grade\n"
    "\n"
    "\n"
    "def test_grade_pass():\n"
    '    assert grade(90) == "pass"\n'
)

_IMPL_CODE = 'def grade(score):\n    return "pass" if score >= 60 else "fail"\n'


class _FakeResponse:
    def __init__(self, status_code: int = 200, json_data: dict | list | None = None) -> None:
        self.status_code = status_code
        self._json = json_data if json_data is not None else {}

    def json(self) -> dict | list:
        return self._json  # type: ignore[return-value]

    def raise_for_status(self) -> None:
        assert self.status_code < 400, f"unexpected HTTP {self.status_code}"


class _FakeClient:
    """Records requests and replays canned responses in order."""

    def __init__(self, responses: list[_FakeResponse]) -> None:
        self._responses = list(responses)
        self.requests: list[dict] = []

    async def __aenter__(self) -> "_FakeClient":
        return self

    async def __aexit__(self, *args: object) -> bool:
        return False

    async def _next(self, method: str, url: str, **kwargs) -> _FakeResponse:
        self.requests.append({"method": method, "url": url, **kwargs})
        assert self._responses, f"no canned response left for {method} {url}"
        return self._responses.pop(0)

    async def get(self, url: str, headers=None, params=None) -> _FakeResponse:
        return await self._next("GET", url, headers=headers, params=params)

    async def post(self, url: str, headers=None, json=None) -> _FakeResponse:
        return await self._next("POST", url, headers=headers, json=json)

    async def put(self, url: str, headers=None, json=None) -> _FakeResponse:
        return await self._next("PUT", url, headers=headers, json=json)


@pytest_asyncio.fixture(autouse=True)
async def _cleanup_background_tasks() -> AsyncGenerator[None, None]:
    yield
    await drain_review_tasks()


async def _user_id(db: AsyncSession, username: str) -> UUID:
    row = (await db.execute(select(User).where(User.username == username))).scalar_one()
    return row.id


async def _seed_tdd_pair(db: AsyncSession, owner_id: UUID, *, title: str) -> Requirement:
    requirement = Requirement(
        title=f"GitHub PR 需求 {title}",
        description="v0.24.0 GitHub 主动 PR 测试",
        owner_id=owner_id,
    )
    db.add(requirement)
    await db.flush()
    db.add(
        RequirementTask(
            requirement_id=requirement.id,
            owner_id=owner_id,
            order_index=0,
            title=title,
            description="",
            acceptance_criteria=["及格判定正确"],
            priority="medium",
            language="python",
            status="completed",
            test_code=_TEST_CODE,
            implementation_code=_IMPL_CODE,
            last_test_status="passed",
        )
    )
    await db.commit()
    return requirement


@pytest.mark.asyncio
async def test_github_service_branch_commit_and_pr_rest_calls(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """create_branch / commit_file / create_pull_request hit the expected REST
    endpoints with the right payloads; a 422 re-uses an existing open PR."""

    responses = [
        # create_branch: branch missing (404) -> resolve source sha -> create ref
        _FakeResponse(404),
        _FakeResponse(200, {"object": {"sha": "base-sha-000"}}),
        _FakeResponse(201, {"ref": "refs/heads/argus/req-abcd1234"}),
        # create_branch (idempotent re-run): branch already exists
        _FakeResponse(200, {"object": {"sha": "new-sha-999"}}),
        # commit_file
        _FakeResponse(
            200,
            {
                "commit": {"sha": "commit-sha-111"},
                "content": {"path": "task_01_grade_impl.py", "html_url": "https://x/impl"},
            },
        ),
        # create_pull_request: 422 already-exists -> list open PRs -> reuse
        _FakeResponse(422),
        _FakeResponse(
            200,
            [
                {
                    "number": 7,
                    "html_url": "https://github.com/octo/demo/pull/7",
                    "head": {"sha": "head-sha-777"},
                }
            ],
        ),
    ]
    client = _FakeClient(responses)

    def _factory(**kwargs) -> _FakeClient:
        return client

    monkeypatch.setattr(github_service.httpx, "AsyncClient", _factory)

    branch_a = await github_service.create_branch(
        "octo/demo",
        "argus/req-abcd1234",
        from_branch="main",
        token="ghp_fake",
    )
    assert branch_a is True
    calls = [(r["method"], r["url"]) for r in client.requests[:3]]
    assert calls == [
        ("GET", "https://api.github.com/repos/octo/demo/git/ref/heads/argus/req-abcd1234"),
        ("GET", "https://api.github.com/repos/octo/demo/git/ref/heads/main"),
        ("POST", "https://api.github.com/repos/octo/demo/git/refs"),
    ]
    assert client.requests[2]["json"] == {
        "ref": "refs/heads/argus/req-abcd1234",
        "sha": "base-sha-000",
    }

    # Second call is idempotent (branch exists -> True, no extra POST).
    branch_b = await github_service.create_branch(
        "octo/demo", "argus/req-abcd1234", from_branch="main", token="ghp_fake"
    )
    assert branch_b is True
    assert len(client.requests) == 4

    committed = await github_service.commit_file(
        "octo/demo",
        "task_01_grade_impl.py",
        _IMPL_CODE,
        branch="argus/req-abcd1234",
        message="add impl",
        token="ghp_fake",
    )
    assert committed["commit_sha"] == "commit-sha-111"
    put = client.requests[4]
    assert put["method"] == "PUT"
    assert put["url"] == "https://api.github.com/repos/octo/demo/contents/task_01_grade_impl.py"
    assert put["json"]["branch"] == "argus/req-abcd1234"
    assert put["json"]["content"] == base64.b64encode(_IMPL_CODE.encode("utf-8")).decode("ascii")

    pr = await github_service.create_pull_request(
        "octo/demo",
        head="argus/req-abcd1234",
        base_branch="main",
        title="Argus AI: demo",
        body="demo body",
        token="ghp_fake",
    )
    assert pr == {
        "number": 7,
        "html_url": "https://github.com/octo/demo/pull/7",
        "head_sha": "head-sha-777",
    }
    listing = client.requests[6]
    assert listing["params"] == {"head": "octo:argus/req-abcd1234", "state": "open"}


@pytest.mark.asyncio
async def test_submit_pr_endpoint_creates_linked_review(
    client: httpx.AsyncClient,
    db_session: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """submit-pr pushes files, opens the PR, and stores a linked Review whose
    repo/branch/pr_number fields enable the existing PR comment write-back."""

    captured: dict[str, object] = {}

    async def _fake_default(repo, *, token=None, api_base_url=None, timeout=20.0) -> str:
        return "main"

    async def _fake_create_branch(
        repo, branch_name, *, from_branch, token=None, api_base_url=None, timeout=20.0
    ) -> bool:
        captured["branch"] = branch_name
        captured["from_branch"] = from_branch
        return True

    async def _fake_commit(
        repo, path, content, *, branch, message, token=None, api_base_url=None, timeout=20.0
    ) -> dict:
        captured.setdefault("files", []).append((path, content))
        return {
            "commit_sha": "commit-sha-1",
            "path": path,
            "html_url": f"https://github.com/{repo}/blob/{branch}/{path}",
        }

    async def _fake_pr(
        repo,
        *,
        head,
        base_branch,
        title,
        body="",
        token=None,
        api_base_url=None,
        timeout=20.0,
    ) -> dict:
        captured["pr_title"] = title
        captured["pr_body"] = body
        return {
            "number": 42,
            "html_url": "https://github.com/octo/demo/pull/42",
            "head_sha": "head-sha-42",
        }

    monkeypatch.setattr(github_service, "get_default_branch", _fake_default)
    monkeypatch.setattr(github_service, "create_branch", _fake_create_branch)
    monkeypatch.setattr(github_service, "commit_file", _fake_commit)
    monkeypatch.setattr(github_service, "create_pull_request", _fake_pr)

    reg = await register_user(client, "pr_user", "pr@example.com", "Password123!")
    assert reg.status_code == 201, reg.text
    headers = auth_headers(reg.json()["access_token"])
    uid = await _user_id(db_session, "pr_user")

    requirement = await _seed_tdd_pair(db_session, uid, title="及格判定")

    resp = await client.post(
        f"/api/requirements/{requirement.id}/pipeline/submit-pr",
        headers=headers,
        json={"repo": "octo/demo", "token": "ghp_fake"},
    )
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["repo"] == "octo/demo"
    assert body["pr_number"] == 42
    assert body["pr_url"] == "https://github.com/octo/demo/pull/42"
    assert body["files_committed"] == 2  # test + impl
    assert body["branch"].startswith("argus/req-")
    assert body["branch"] == captured["branch"]
    assert captured["from_branch"] == "main"
    assert "Argus AI" in str(captured["pr_title"])
    assert "平均行覆盖率" in str(captured["pr_body"]) or "覆盖率未测量" in str(captured["pr_body"])
    files = captured["files"]
    assert any(p.endswith("_test.py") for p, _ in files)
    assert any(p.endswith("_impl.py") for p, _ in files)

    review = (
        await db_session.execute(
            select(Review).where(Review.requirement_id == requirement.id)
        )
    ).scalar_one()
    assert review.repo_name == "octo/demo"
    assert review.branch == body["branch"]
    assert review.pr_number == 42
    assert review.source == "pipeline"
    assert "task_00" in review.raw_diff
    await db_session.refresh(requirement)
    assert requirement.pipeline_stage == "review"


@pytest.mark.asyncio
async def test_submit_pr_rejections(
    client: httpx.AsyncClient,
    db_session: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """submit-pr refuses requests without TDD artifacts or without any token."""

    from app.core.config import settings

    monkeypatch.setattr(settings, "GITHUB_TOKEN", "")

    reg = await register_user(client, "pr_409_user", "pr_409@example.com", "Password123!")
    assert reg.status_code == 201
    headers = auth_headers(reg.json()["access_token"])
    uid = await _user_id(db_session, "pr_409_user")

    # 1) No TDD artifacts yet.
    requirement = Requirement(title="空产物需求", description="", owner_id=uid)
    db_session.add(requirement)
    await db_session.commit()

    resp = await client.post(
        f"/api/requirements/{requirement.id}/pipeline/submit-pr",
        headers=headers,
        json={"repo": "octo/demo", "token": "ghp_fake"},
    )
    assert resp.status_code == 409
    assert "TDD 产物" in resp.json()["detail"]

    # 2) Artifacts exist but no token anywhere.
    requirement2 = await _seed_tdd_pair(db_session, uid, title="无令牌推送")
    resp2 = await client.post(
        f"/api/requirements/{requirement2.id}/pipeline/submit-pr",
        headers=headers,
        json={"repo": "octo/demo"},
    )
    assert resp2.status_code == 409
    assert "GitHub Token" in resp2.json()["detail"]
