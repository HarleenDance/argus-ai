"""Smart terminal unit tests: safety classification, crypto, API, agent fallback."""

from __future__ import annotations

from app.core.crypto import decrypt_secret, encrypt_secret
from app.services.terminal_safety import classify_command


class TestCommandSafety:
    def test_dangerous_rm_rf_root(self) -> None:
        result = classify_command("rm -rf /")
        assert result["risk_level"] == "dangerous"
        assert result["reason"]

    def test_dangerous_mkfs_and_dd(self) -> None:
        assert classify_command("mkfs.ext4 /dev/sda1")["risk_level"] == "dangerous"
        assert classify_command("dd if=/dev/zero of=/dev/sda")["risk_level"] == "dangerous"

    def test_dangerous_shutdown_and_drop_database(self) -> None:
        assert classify_command("shutdown -h now")["risk_level"] == "dangerous"
        assert classify_command("echo x | psql -c 'DROP DATABASE prod'")["risk_level"] == "dangerous"

    def test_confirm_rm_rf_subdir(self) -> None:
        result = classify_command("rm -rf /tmp/build")
        assert result["risk_level"] == "confirm"

    def test_confirm_systemctl_restart(self) -> None:
        assert classify_command("systemctl restart nginx")["risk_level"] == "confirm"
        assert classify_command("docker rm web")["risk_level"] == "confirm"

    def test_safe_readonly(self) -> None:
        for cmd in ("ls -la", "df -h", "uptime", "docker ps -a", "systemctl status nginx", ""):
            assert classify_command(cmd)["risk_level"] == "safe"


class TestCredentialCrypto:
    def test_roundtrip(self) -> None:
        cipher = encrypt_secret("czm123456")
        assert cipher and cipher != "czm123456"
        assert decrypt_secret(cipher) == "czm123456"

    def test_empty_stays_empty(self) -> None:
        assert encrypt_secret("") == ""
        assert decrypt_secret("") == ""

    def test_corrupted_cipher_returns_empty(self) -> None:
        assert decrypt_secret("not-a-fernet-token") == ""


class TestTerminalHostApi:
    async def test_create_list_update_delete_host(self, client) -> None:
        reg = await client.post(
            "/api/auth/register",
            json={"username": "termuser", "email": "termuser@test.dev", "password": "secret123"},
        )
        token = reg.json()["access_token"]
        h = {"Authorization": f"Bearer {token}"}

        created = await client.post(
            "/api/terminals/hosts",
            json={"name": "prod-server", "host": "127.0.0.1", "port": 22, "username": "root",
                  "password": "pass123", "label": "prod"},
            headers=h,
        )
        assert created.status_code == 201
        body = created.json()
        assert body["name"] == "prod-server"
        assert body["status"] == "unknown"
        assert "password" not in body
        host_id = body["id"]

        listed = await client.get("/api/terminals/hosts", headers=h)
        assert listed.status_code == 200
        assert listed.json()["total"] == 1

        updated = await client.patch(
            f"/api/terminals/hosts/{host_id}",
            json={"label": "staging", "password": "newpass"},
            headers=h,
        )
        assert updated.status_code == 200
        assert updated.json()["label"] == "staging"

        deleted = await client.delete(f"/api/terminals/hosts/{host_id}", headers=h)
        assert deleted.status_code == 204
        assert (await client.get("/api/terminals/hosts", headers=h)).json()["total"] == 0

    async def test_host_isolation_between_users(self, client) -> None:
        reg_a = await client.post(
            "/api/auth/register",
            json={"username": "termusera", "email": "a@t.dev", "password": "secret123"},
        )
        reg_b = await client.post(
            "/api/auth/register",
            json={"username": "termuserb", "email": "b@t.dev", "password": "secret123"},
        )
        ha = {"Authorization": f"Bearer {reg_a.json()['access_token']}"}
        hb = {"Authorization": f"Bearer {reg_b.json()['access_token']}"}

        created = await client.post(
            "/api/terminals/hosts",
            json={"name": "a-server", "host": "127.0.0.1", "username": "root", "password": "x"},
            headers=ha,
        )
        host_id = created.json()["id"]
        # user B cannot see or mutate user A's host
        assert (await client.get("/api/terminals/hosts", headers=hb)).json()["total"] == 0
        forbidden = await client.delete(f"/api/terminals/hosts/{host_id}", headers=hb)
        assert forbidden.status_code == 403


class TestCommandChannel:
    async def test_dangerous_command_is_blocked_without_ssh(self, client) -> None:
        reg = await client.post(
            "/api/auth/register",
            json={"username": "termguard", "email": "guard@t.dev", "password": "secret123"},
        )
        h = {"Authorization": f"Bearer {reg.json()['access_token']}"}
        host = (await client.post(
            "/api/terminals/hosts",
            json={"name": "srv", "host": "127.0.0.1", "username": "root", "password": "x"},
            headers=h,
        )).json()

        blocked = await client.post(
            f"/api/terminals/hosts/{host['id']}/commands",
            json={"command": "rm -rf /"},
            headers=h,
        )
        assert blocked.status_code == 200
        body = blocked.json()
        assert body["executed"] is False
        assert body["risk_level"] == "dangerous"
        assert "拦截" in body["stderr"]

        # audit row recorded as blocked
        audit = await client.get("/api/terminals/commands", headers=h)
        assert audit.json()["total"] == 1
        assert audit.json()["items"][0]["result_action"] == "blocked"

    async def test_confirm_command_requires_explicit_flag(self, client) -> None:
        reg = await client.post(
            "/api/auth/register",
            json={"username": "termconfirm", "email": "cf@t.dev", "password": "secret123"},
        )
        h = {"Authorization": f"Bearer {reg.json()['access_token']}"}
        host = (await client.post(
            "/api/terminals/hosts",
            json={"name": "srv", "host": "127.0.0.1", "username": "root", "password": "x"},
            headers=h,
        )).json()

        pending = await client.post(
            f"/api/terminals/hosts/{host['id']}/commands",
            json={"command": "systemctl restart nginx"},
            headers=h,
        )
        assert pending.json()["executed"] is False
        assert pending.json()["risk_level"] == "confirm"


class TestAgentFallback:
    async def test_plan_uses_deterministic_fallback(self, client) -> None:
        reg = await client.post(
            "/api/auth/register",
            json={"username": "termplan", "email": "plan@t.dev", "password": "secret123"},
        )
        h = {"Authorization": f"Bearer {reg.json()['access_token']}"}
        host = (await client.post(
            "/api/terminals/hosts",
            json={"name": "srv", "host": "127.0.0.1", "username": "root", "password": "x"},
            headers=h,
        )).json()

        plan = await client.post(
            "/api/terminals/agent/plan",
            json={"host_id": host["id"], "goal": "检查服务器磁盘和内存使用情况"},
            headers=h,
        )
        assert plan.status_code == 201
        body = plan.json()
        assert body["is_fallback"] is True
        assert len(body["steps"]) >= 2
        commands = [s["command"] for s in body["steps"]]
        assert any("df" in c for c in commands)
        assert any("free" in c for c in commands)
        assert body["status"] == "draft"

    async def test_explain_returns_dictionary_fallback(self, client) -> None:
        reg = await client.post(
            "/api/auth/register",
            json={"username": "termexp", "email": "exp@t.dev", "password": "secret123"},
        )
        h = {"Authorization": f"Bearer {reg.json()['access_token']}"}
        res = await client.post(
            "/api/terminals/agent/explain", json={"command": "df -h"}, headers=h
        )
        assert res.status_code == 200
        body = res.json()
        assert body["is_fallback"] is True
        assert body["risk_level"] == "safe"
        assert "磁盘" in body["explanation"]

    async def test_suggest_completions_from_history(self, client) -> None:
        reg = await client.post(
            "/api/auth/register",
            json={"username": "termsug", "email": "sug@t.dev", "password": "secret123"},
        )
        h = {"Authorization": f"Bearer {reg.json()['access_token']}"}
        host = (await client.post(
            "/api/terminals/hosts",
            json={"name": "srv", "host": "127.0.0.1", "username": "root", "password": "x"},
            headers=h,
        )).json()
        # plant an audited command as history
        await client.post(
            f"/api/terminals/hosts/{host['id']}/commands",
            json={"command": "docker ps -a --format '{{.Names}}'", "confirm": True},
            headers=h,
        )
        res = await client.post(
            "/api/terminals/agent/suggest",
            json={"host_id": host["id"], "prefix": "docker"},
            headers=h,
        )
        body = res.json()
        assert body["suggestions"]
        assert all(s.startswith("docker") for s in body["suggestions"])
