# CAD Engineer · Current scope

Experiment with constrained sketches and geometry in a browser interface backed by Rust.

The solver rejects angle, parallel, perpendicular and point-on-plane constraints. Start with a supported distance or fixed-point example.

## Validation boundaries

Start with the [source instructions](../README.md) and the [example or implementation](../crates/constraint-solver/src/lib.rs). Compare the observed result with the expected behavior before relying on it.

The root build also needs Rust. The browser work lives under `frontend/`.

Run `python scripts/check-public-source.py` with Python 3.10 or later for an offline link and inventory check. It does not install dependencies, start a service or validate application behavior.

## Roadmap and limits

The status labels below come from source or project notes. A TODO records an idea without a delivery date or commitment.

- **Unavailable** · Angle, parallel, perpendicular and point-on-plane operations return unsupported errors. [Source](../crates/constraint-solver/src/lib.rs)
- **Unavailable** · 2D sketch evaluation and assembly rebuild are incomplete. [Source](../crates/parametric-core/src/lib.rs)

## Reporting results

Record the commit, operating system, tool versions, exact command and observed output. Distinguish source checks from interactive use, installation and release qualification. Mark checks that require unavailable inputs as unverified.
