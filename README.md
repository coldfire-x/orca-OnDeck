# On Deck

An Orca plugin for parking and copying draft messages (`storage:own` capability only).

## Development (Offline)

```sh
orca plugin validate . --json
npx -p typescript tsc -p .
orca plugin test .
orca plugin check .
orca plugin inspect . --json
```
