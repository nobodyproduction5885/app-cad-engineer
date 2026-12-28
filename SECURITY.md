# Security policy for CAD Engineer

## Reporting a problem

Use [GitHub private reporting](https://github.com/nobodyproduction5885/app-cad-engineer/security/advisories/new) if the repository offers it. If the form is unavailable, open an issue asking only for a private contact. Keep technical details private until a channel is agreed.

Include the affected commit, operating system, dependency versions, impact and a minimal example using fictional data. Remove credentials, identifying details, logs containing personal paths and private project files. Never post sensitive material in a public issue.

## Review scope

Reports about the current default branch are useful for this source edition. No release support window or response time is guaranteed. See the [project limits](docs/STATUS.md).

The solver rejects angle, parallel, perpendicular and point-on-plane constraints. Start with a supported distance or fixed-point example.

Use an isolated copy for evaluation. Inspect installation scripts and dependencies before enabling them. Keep local listeners on loopback unless you have reviewed authentication and network access. Protect backups independently from the checkout.

## Optional physics dependencies

Default geometry builds do not need the physics stack. Keep the `kinematics/physics` feature off when evaluating untrusted files. Enabling this feature brings in `rapier3d`, `parry3d` and `rstar`. The locked chain still includes `heapless` 0.8.0, which has [open safety advisories](https://rustsec.org/packages/heapless.html).

Compare `cargo tree --locked --workspace` with `cargo tree --locked --workspace --features kinematics/physics` before enabling physics. Recheck the advisories and run the physics tests after updating the dependency chain. Passing the default workspace tests does not qualify optional physics.
