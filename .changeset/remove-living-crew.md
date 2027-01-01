---
"@dirijen/web": minor
"@dirijen/web-sdk": minor
---

Remove the animated agent crew. Agents are now plain rows with their harness icon and name; the crew dock, stage, story strips, mascot avatars, their settings, and the "Toggle agent strip" command are gone.

**Breaking for plugins:** `AgentAvatar` and the `coordination.crewWorld`, `coordination.crewBadge`, and `coordination.avatarPack` extension points are removed from `@dirijen/web-sdk`.
