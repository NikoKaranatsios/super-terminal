# Changelog

## Unreleased

- Owner authentication uses a per-start `0600` credential in the data directory. Electron retrieves it through the main process and browser development prompts for it. Local automation must read `owner-<port>.token` as the owning user. The dashboard HTML contains no credential.
- The owner API defaults to port 4319. Port 4317 is reserved for the scoped agent listener so existing default-port SSH tunnels can keep using their managed agent endpoint. For upgrades from an old custom owner port, choose a different owner port and reserve the previous one as `SUPER_TERMINAL_AGENT_PORT`, or disconnect the old SSH transports before binding the owner API to that port. Reattach existing remote tmux sessions through **Reconnect remote**. Browser-local settings from the previous origin remain at that origin.
- Host-mode browser access to loopback, private, link-local and reserved destinations requires the explicit `SUPER_TERMINAL_BROWSER_ALLOW_PRIVATE=1` development setting. Container-local previews keep using the team's network policy.
- New SSH workspace directories use target-derived identifiers. Existing distinct directories remain configured. Ambiguous or overlapping legacy mappings block writes until reconciled. Saves stage replacements next to their destinations and roll back on partial failure.
- Grok rejects linked project MCP config paths. Restricted isolated teams require a rebuilt image and a gateway bound to the team subnet. Release any retained gateway from an older build through the team controls before starting the upgraded gateway.
