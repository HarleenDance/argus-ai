"""Owner-confirmed, aggregate-only project messages. No destination from the browser."""
import base64
import hashlib
import hmac
import time
from urllib.parse import urlencode, urlsplit

import httpx
from fastapi import HTTPException

from app.services.team_ci import connection

HOSTS = {
    "feishu": ("open.feishu.cn", "/open-apis/bot/v2/hook/"),
    "dingtalk": ("oapi.dingtalk.com", "/robot/send"),
    "wecom": ("qyapi.weixin.qq.com", "/cgi-bin/webhook/send"),
}


def preview(pid, channel, snapshot):
    url = str(connection(pid).get(channel, ""))
    try:
        parts = urlsplit(url)
    except ValueError:
        raise HTTPException(409, "群机器人地址格式错误") from None
    host, path = HOSTS[channel]
    if (parts.scheme != "https" or parts.netloc != host or parts.fragment
            or not (parts.path.startswith(path) if channel == "feishu" else parts.path == path)):
        raise HTTPException(409, "请管理员配置本项目的官方机器人 HTTPS 地址")
    stats = snapshot["stats"]
    lines = [f"Argus AI 项目晨会 · {str(pid)[:8]}",
             f"需求 {stats['requirements']} · 任务 {stats['tasks']} · 沙盒实测通过 {stats['measured']}",
             f"双人验收 {stats['accepted']}/{stats['paired']}"]
    lines.extend(f"{a['label']} {a['count']} · {a['action']}" for a in snapshot["agenda"][:6])
    lines.append("仅统计共享需求，提醒可能重叠，发布前请核对原始凭证。")
    text = "\n".join(lines)
    digest = hashlib.sha256((url + text).encode()).hexdigest()
    return {"text": text, "digest": digest, "channel": channel}


async def deliver(pid, channel, text):
    cfg = connection(pid)
    url = str(cfg[channel])
    key = str(cfg.get(channel + "_secret", ""))
    payload = {"msgtype": "text", "text": {"content": text}}
    if channel == "feishu":
        payload = {"msg_type": "text", "content": {"text": text}}
        if key:
            ts = str(int(time.time()))
            sig = hmac.new(f"{ts}\n{key}".encode(), b"", hashlib.sha256).digest()
            payload.update(timestamp=ts, sign=base64.b64encode(sig).decode())
    if channel == "dingtalk" and key:
        ts = str(int(time.time() * 1000))
        sig = hmac.new(key.encode(), f"{ts}\n{key}".encode(), hashlib.sha256).digest()
        url += "&" + urlencode({"timestamp": ts, "sign": base64.b64encode(sig).decode()})
    try:
        async with httpx.AsyncClient(timeout=8, follow_redirects=False, trust_env=False) as client:
            response = await client.post(url, json=payload)
            data = response.json()
            if response.is_success and isinstance(data, dict) and data.get("code" if channel == "feishu" else "errcode") == 0:
                return
    except (httpx.HTTPError, ValueError):
        pass
    raise HTTPException(502, "未收到机器人成功回执，请先核对群消息与服务配置，再决定是否重试")
