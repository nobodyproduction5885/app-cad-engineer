# CAD Engineer

**Application** · Source under review

Experiment with constrained sketches and geometry in a browser interface backed by Rust.

[Current scope](docs/STATUS.md) · [Security](SECURITY.md) · [Contributing](CONTRIBUTING.md)

## Try a small example

Start with [`crates/constraint-solver/src/lib.rs`](crates/constraint-solver/src/lib.rs).

Start with the fixed-point test and compare it with the unsupported-constraint test. The parametric core also limits sketch-to-profile evaluation and assembly rebuild.

## Scope and data

The solver rejects angle, parallel, perpendicular and point-on-plane constraints. Start with a supported distance or fixed-point example.

Use fictional inputs in a separate workspace. Keep credentials, personal data, exports and backups outside the checkout.

## Check the source

Use Node 24.18 or a compatible later 24.x release and npm. See [package scripts](package.json) for the full command list. Start in a clean checkout at the repository root.

```sh
npm ci --ignore-scripts
npm run build
```

The root build also needs Rust. The browser work lives under `frontend/`.

The [constraint solver](crates/constraint-solver/src/lib.rs) includes unit tests. Use `cargo test --locked -p constraint-solver` for that component. The `test:actual-app-browser` runner is absent from this checkout. Keep the optional physics feature off while reviewing unfamiliar files and read the [physics dependency notes](SECURITY.md).

These checks cover selected components. See [validation boundaries](docs/STATUS.md) before using the results to assess a release.

## License

[Source-available evaluation](LICENSE) applies to the original project material. Third-party components retain their own terms.
