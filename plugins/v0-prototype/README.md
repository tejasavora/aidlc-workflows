# v0-prototype (AI-DLC plugin)

Adds one Ideation stage, `v0-prototype-clickable`, after Rough Mockups: the
product owner hands in Figma frame links, AI-DLC asks before each call and
builds a clickable prototype in a private v0 chat through the v0 MCP tools,
records the chat link, and collects the product owner's click-through findings.
Requirements Analysis and Refined Mockups read those findings (two additive
contributions).

- Scopes: `enterprise`, `feature`, `mvp` (where Rough Mockups runs).
- Needs: the v0 MCP connected in the session (`claude mcp add --transport http v0 https://v0.app/api/mcp`, then `/mcp` to sign in), and a v0 account whose Figma connection can open the file.
- No API keys. No deploys. Model `v0-pro`, chat privacy `private`.
