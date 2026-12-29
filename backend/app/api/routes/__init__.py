"""API router aggregation under /api prefix."""

from __future__ import annotations

from fastapi import APIRouter

from app.api.routes import (
    admin,
    agent_traces,
    studio,
    lab,
    agents,
    auth,
    backup,
    chat,
    dashboard,
    deployments,
    eval,
    handoffs,
    health,
    insights,
    instructions,
    issues,
    knowledge,
    llm_providers,
    local_agent,
    market,
    notifications,
    projects,
    reports,
    reviews,
    sdd,
    skills,
    stats,
    team_ops,
    terminals,
    webhooks,
    workflow,
    workspace,
)

api_router = APIRouter(prefix="/api")
api_router.include_router(health.api_router)
api_router.include_router(auth.router)
api_router.include_router(admin.router)
api_router.include_router(studio.router)
api_router.include_router(lab.router)
api_router.include_router(reviews.router)
api_router.include_router(issues.router)
api_router.include_router(dashboard.router)
api_router.include_router(stats.router)
api_router.include_router(webhooks.router)
api_router.include_router(chat.router)
api_router.include_router(workflow.router)
api_router.include_router(handoffs.router)
api_router.include_router(projects.router)
api_router.include_router(team_ops.router)
api_router.include_router(deployments.router)
api_router.include_router(workspace.router)
api_router.include_router(terminals.router)
api_router.include_router(skills.router)
api_router.include_router(agents.router)
api_router.include_router(agent_traces.router)
api_router.include_router(llm_providers.router)
api_router.include_router(local_agent.router)
api_router.include_router(market.router)
api_router.include_router(notifications.router)
api_router.include_router(reports.router)
api_router.include_router(knowledge.router)
api_router.include_router(sdd.router)
api_router.include_router(eval.router)
api_router.include_router(insights.router)
api_router.include_router(instructions.router)
api_router.include_router(backup.router)
