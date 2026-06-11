# Running Beacon as a Windows Service

For "cold start from the phone" (the daemon answers even when no one is logged in and no
terminal is open), run it as a service. Two common options:

## Option A — NSSM (simplest)

[NSSM](https://nssm.cc/) wraps any exe as a service.

```powershell
choco install nssm -y                       # if you have Chocolatey
$node = (Get-Command node).Source
$root = "D:\Claude\beacon"
nssm install Beacon $node "$root\daemon\server.js"
nssm set Beacon AppDirectory $root
nssm set Beacon AppStdout "$root\beacon.log"
nssm set Beacon AppStderr "$root\beacon.log"
nssm set Beacon Start SERVICE_AUTO_START
nssm start Beacon
```

Stop / remove:

```powershell
nssm stop Beacon
nssm remove Beacon confirm
```

## Option B — built-in sc.exe + a wrapper

`sc.exe` expects a real service binary, so point it at a tiny wrapper or use
`New-Service` with a command that launches node. NSSM is recommended over fighting this.

## Notes

- The service account needs access to the project directories you launch jobs in
  (`defaultCwd` / preset `cwd`s) and to any tools those jobs call (e.g. `claude`, `npm`).
  Running as your user (NSSM: `nssm set Beacon ObjectName .\YourUser YourPassword`) avoids
  PATH/credential surprises with CLIs that expect a user profile.
- Tailscale must be up before Beacon binds to the 100.x address. If the service starts too
  early, set its `host` to `0.0.0.0` (token still protects it) or add a Tailscale dependency.
- Keep `config.json` (with the token) readable only by the service account.
