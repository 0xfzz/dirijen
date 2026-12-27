---
"@dirijen/coordination": minor
"@dirijen/cli": minor
"@dirijen/web": patch
"@dirijen/runtime": patch
---

Coordinator agents are now human-catalog consumers only: they no longer receive `catalog-write` or `allowUncatalogedModels`, and broker `catalog.recommend` / `catalog.discover` plus `match`, `adapterId`/`model`, and uncataloged `agent_spawn` calls fail closed for coordinator leases. Spawning requires an explicit, human-configured catalog `profileId`; when no ready profile is available the coordinator ends its turn and asks the person to fill the agent catalog in Settings → Agent Catalog (or `dirijen agent catalog set` from their own terminal). Host daemon and human CLI catalog setup remain unchanged.
