# CAD Engineer

Edit constrained sketches and geometry using a Rust engine and browser interface.

## Source overview

The workspace includes `crates/`, `frontend/`.

See `package.json`, `Cargo.toml` for dependencies and toolchain settings.

This source snapshot is under review. Some assets, datasets and local configuration may be absent. The checks below cover selected components. Full runtime behavior remains unverified.

## Local data

Keep personal workspaces, browser profiles, credentials, backups and exports outside this checkout. Use fictional test inputs. Review changes in a separate copy before sharing. Ignore rules cannot protect tracked files.


## Source checks

- Install dependencies with npm ci --ignore-scripts and run npm run build.
- Check Rust with cargo check --locked --manifest-path Cargo.toml after preparing any desktop resources. This does not produce an installer.

## License

Source-available evaluation. See the root license file for the applicable terms. Third-party material retains its own terms.
